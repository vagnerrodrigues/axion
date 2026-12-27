import { randomBytes, randomUUID } from "node:crypto";
import {
  BadRequestException, ConflictException, ForbiddenException, GoneException, Injectable, NotFoundException, ServiceUnavailableException, UnauthorizedException,
} from "@nestjs/common";
import { hash, verify } from "@node-rs/argon2";
import { and, eq, isNull, or, lt, sql } from "drizzle-orm";
import { clientContacts, identities, invitations, memberships, sessions, supportAccessGrants, tenantRequests, tenants, withContext, type Db } from "@axion/db";
import { insertSlaPolicy, standardSlaPolicy } from "../business/sla-defaults.js";
import { assertSeat } from "../team/team.service.js";
import { resolveModules, trialExpired } from "../platform/modules.js";
import { AuditService } from "../audit/audit.service.js";
import { InjectDb } from "../db/db.module.js";
import { mailConfig } from "../mail/mail.config.js";
import { queuePasswordReset } from "../mail/queue.js";
import type { AcceptInvitationInput, ChangePasswordInput, LoginInput, MfaDisableInput, ProfileInput, SignupInput } from "./auth.schemas.js";
import { encryptionKey, newRecoveryCodes, newTotpSecret, normalizeRecovery, open, otpauthUrl, seal, verifyTotp } from "./totp.js";
import { hashToken, newSessionToken } from "./tokens.js";

const SESSION_TTL_MS = Number(process.env.SESSION_TTL_HOURS ?? 12) * 3_600_000;
// Hash fixo usado quando o e-mail não existe, para o tempo de resposta não revelar contas.
const DUMMY_HASH_PROMISE = hash("axion-dummy-password-for-timing");

/** open: cria a organização na hora; approval (padrão): vira pedido para o Console; closed: desligado. */
export const signupMode = () => (["open", "approval", "closed"].includes(process.env.SIGNUP_MODE ?? "") ? process.env.SIGNUP_MODE : "approval") as "open" | "approval" | "closed";

export type LoginResult =
  | { status: "ok"; token: string; tenantId: string }
  | { status: "platform"; token: string }
  | { status: "mfa_required"; token: string }
  | { status: "select_tenant"; token: string; tenants: { id: string; name: string }[] };

export function slugify(name: string): string {
  const base = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "tenant";
  return `${base}-${randomBytes(3).toString("hex")}`;
}

@Injectable()
export class AuthService {
  constructor(@InjectDb() private readonly db: Db, private readonly audit: AuditService) {}

  /** Cadastro com aprovação: cria a conta (sem organização) e o pedido. Não abre sessão. */
  async requestTenant(input: SignupInput) {
    const passwordHash = await hash(input.password);
    try {
      await this.db.transaction(async (outer) => {
        const [identity] = await outer.insert(identities)
          .values({ email: input.email, name: input.name, passwordHash, locale: input.locale }).returning({ id: identities.id });
        await withContext(outer as unknown as Db, { identityId: identity!.id }, (tx) =>
          tx.insert(tenantRequests).values({ identityId: identity!.id, organizationName: input.tenantName, locale: input.locale }));
      });
    } catch (e) {
      const code = (e as { cause?: { code?: string }; code?: string }).cause?.code ?? (e as { code?: string }).code;
      if (code === "23505") throw new ConflictException({ code: "email_taken" });
      throw e;
    }
    return { status: "pending" as const };
  }

  /** Cria tenant + identidade admin e já devolve uma sessão (SIGNUP_MODE=open). */
  async signup(input: SignupInput, ip: string | null) {
    const tenantId = randomUUID();
    const passwordHash = await hash(input.password);
    try {
      return await this.db.transaction(async (outer) => {
        const [identity] = await outer.insert(identities)
          .values({ email: input.email, name: input.name, passwordHash, locale: input.locale })
          .returning({ id: identities.id });
        if (!identity) throw new Error("falha ao criar identidade");
        await withContext(outer as unknown as Db, { tenantId, identityId: identity.id }, async (tx) => {
          await tx.insert(tenants).values({ id: tenantId, name: input.tenantName, slug: slugify(input.tenantName), defaultLocale: input.locale });
          await tx.insert(memberships).values({ tenantId, identityId: identity.id, role: "admin" });
          await this.audit.record(tx, { tenantId, actorType: "user", actorId: identity.id, action: "tenant.created", targetType: "tenant", targetId: tenantId, ip });
          // Toda organização nasce com SLA de horário comercial, para os chamados já terem prazo.
          const sla = await insertSlaPolicy(tx, tenantId, standardSlaPolicy(input.locale));
          await this.audit.record(tx, { tenantId, actorType: "system", actorId: null, action: "sla_policy.created", targetType: "sla_policy", targetId: sla.id, metadata: { name: sla.name, standard: true }, ip });
        });
        const token = newSessionToken();
        await outer.insert(sessions).values({ tokenHash: hashToken(token), identityId: identity.id, tenantId, expiresAt: new Date(Date.now() + SESSION_TTL_MS) });
        return { token, tenantId };
      });
    } catch (e) {
      const code = (e as { cause?: { code?: string }; code?: string }).cause?.code ?? (e as { code?: string }).code;
      if (code === "23505") throw new ConflictException({ code: "email_taken" });
      throw e;
    }
  }

  /** Descoberta do método de login pelo e-mail. SSO por domínio entra depois. */
  discover(_email: string) {
    return { method: "password" as const };
  }

  async login(input: LoginInput, ip: string | null): Promise<LoginResult> {
    const [identity] = await this.db.select().from(identities).where(eq(identities.email, input.email)).limit(1);
    const ok = identity?.passwordHash
      ? await verify(identity.passwordHash, input.password)
      : (await verify(await DUMMY_HASH_PROMISE, input.password), false);
    if (!identity || !ok) throw new UnauthorizedException({ code: "invalid_credentials" });
    const operator = await this.isPlatformAdmin(identity.id);
    if (!(await this.tenantsOf(identity.id)).length && !operator) {
      const [req] = await withContext(this.db, { identityId: identity.id }, (tx) =>
        tx.select({ status: tenantRequests.status }).from(tenantRequests).orderBy(sql`${tenantRequests.createdAt} DESC`).limit(1));
      if (await this.hasExpiredTrial(identity.id)) throw new ForbiddenException({ code: "trial_expired" });
      throw new ForbiddenException({ code: req?.status === "pending" ? "tenant_pending" : req?.status === "rejected" ? "tenant_rejected" : "no_tenant" });
    }

    const token = newSessionToken();
    if (identity.mfaEnabledAt) {
      // Senha certa, mas a sessão só vale depois do código (POST /auth/mfa/verify).
      await this.db.insert(sessions).values({
        tokenHash: hashToken(token), identityId: identity.id, tenantId: null, mfaPending: true,
        expiresAt: new Date(Date.now() + 10 * 60_000),
      });
      return { status: "mfa_required", token };
    }
    return this.openSession(identity.id, token, null, ip);
  }

  async isPlatformAdmin(identityId: string) {
    const [r] = await withContext(this.db, { identityId }, (tx) => tx.execute(sql`SELECT is_platform_admin() AS ok`)) as unknown as { ok: boolean }[];
    return !!r?.ok;
  }

  async platformRole(identityId: string) {
    const [r] = await withContext(this.db, { identityId }, (tx) => tx.execute(sql`SELECT platform_role() AS role`)) as unknown as { role: string | null }[];
    return (r?.role ?? null) as "owner" | "admin" | "support" | "viewer" | null;
  }

  private tenantsOf(identityId: string) {
    return withContext(this.db, { identityId }, (tx) =>
      tx.select({ id: tenants.id, name: tenants.name })
        .from(memberships).innerJoin(tenants, eq(tenants.id, memberships.tenantId))
        .where(and(eq(memberships.identityId, identityId), isNull(memberships.deactivatedAt), eq(tenants.status, "active"),
          sql`NOT (${tenants.plan} = 'trial' AND ${tenants.trialEndsAt} IS NOT NULL AND ${tenants.trialEndsAt} < now())`)));
  }

  private async hasExpiredTrial(identityId: string) {
    const rows = await withContext(this.db, { identityId }, (tx) =>
      tx.select({ plan: tenants.plan, trialEndsAt: tenants.trialEndsAt }).from(memberships).innerJoin(tenants, eq(tenants.id, memberships.tenantId))
        .where(and(eq(memberships.identityId, identityId), isNull(memberships.deactivatedAt), eq(tenants.status, "active"))));
    return rows.some(trialExpired);
  }

  /** Abre (ou promove, após o MFA) a sessão e resolve o tenant: entra direto se só houver um. */
  private async openSession(identityId: string, token: string, pendingSessionId: string | null, ip: string | null): Promise<LoginResult> {
    const mine = await this.tenantsOf(identityId);
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
    if (mine.length === 0) {
      // Conta master (operador sem organização): sessão sem tenant, só serve para o Console.
      if (!(await this.isPlatformAdmin(identityId))) throw new ForbiddenException({ code: "no_tenant" });
      if (pendingSessionId) await this.db.update(sessions).set({ mfaPending: false, expiresAt }).where(eq(sessions.id, pendingSessionId));
      else await this.db.insert(sessions).values({ tokenHash: hashToken(token), identityId, tenantId: null, expiresAt });
      return { status: "platform", token };
    }
    const only = mine.length === 1 ? mine[0]! : null;
    if (pendingSessionId) {
      await this.db.update(sessions).set({ mfaPending: false, tenantId: only?.id ?? null, expiresAt }).where(eq(sessions.id, pendingSessionId));
    } else {
      await this.db.insert(sessions).values({ tokenHash: hashToken(token), identityId, tenantId: only?.id ?? null, expiresAt });
    }
    if (!only) return { status: "select_tenant", token, tenants: mine };
    await withContext(this.db, { tenantId: only.id }, (tx) =>
      this.audit.record(tx, { tenantId: only.id, actorType: "user", actorId: identityId, action: "auth.login", metadata: pendingSessionId ? { mfa: true } : undefined, ip }));
    return { status: "ok", token, tenantId: only.id };
  }

  async selectTenant(sessionId: string, identityId: string, tenantId: string, ip: string | null) {
    const [m] = await withContext(this.db, { identityId }, (tx) =>
      tx.select().from(memberships)
        .where(and(eq(memberships.identityId, identityId), eq(memberships.tenantId, tenantId), isNull(memberships.deactivatedAt))).limit(1));
    if (!m) throw new ForbiddenException({ code: "not_a_member" });
    if (!(await this.tenantsOf(identityId)).some((t) => t.id === tenantId)) throw new ForbiddenException({ code: "tenant_suspended" });
    await this.db.update(sessions).set({ tenantId }).where(eq(sessions.id, sessionId));
    await withContext(this.db, { tenantId }, (tx) =>
      this.audit.record(tx, { tenantId, actorType: "user", actorId: identityId, action: "auth.login", ip }));
    return { status: "ok" as const, tenantId };
  }

  async me(identityId: string, tenantId: string | null, supportGrantId: string | null = null) {
    const [identity] = await this.db
      .select({ id: identities.id, email: identities.email, name: identities.name, locale: identities.locale, timezone: identities.timezone,
        mfaEnabled: sql<boolean>`${identities.mfaEnabledAt} IS NOT NULL`, mustChangePassword: identities.mustChangePassword, theme: identities.theme, assistantAvatar: identities.assistantAvatar,
        avatarVersion: sql<string | null>`CASE WHEN ${identities.avatarKey} IS NULL THEN NULL ELSE (extract(epoch from ${identities.avatarUpdatedAt}) * 1000)::bigint::text END` })
      .from(identities).where(eq(identities.id, identityId)).limit(1);
    const platformAdmin = await this.isPlatformAdmin(identityId);
    const platformRole = platformAdmin ? await this.platformRole(identityId) : null;
    if (!tenantId) return { identity, tenant: null, role: null, platformAdmin, platformRole };
    if (supportGrantId) {
      // Modo suporte: o operador vê a organização como gestor, só leitura, até a autorização vencer.
      const [row] = await withContext(this.db, { tenantId, identityId }, (tx) =>
        tx.select({ id: tenants.id, name: tenants.name, defaultLocale: tenants.defaultLocale, currency: tenants.currency,
          plan: tenants.plan, trialEndsAt: tenants.trialEndsAt, modules: tenants.modules, assistantName: tenants.assistantName, assistantAvatar: tenants.assistantAvatar, expiresAt: supportAccessGrants.expiresAt })
          .from(tenants).innerJoin(supportAccessGrants, eq(supportAccessGrants.tenantId, tenants.id))
          .where(and(eq(tenants.id, tenantId), eq(supportAccessGrants.id, supportGrantId))).limit(1));
      if (!row) return { identity, tenant: null, role: null, platformAdmin, platformRole };
      const { modules, expiresAt, ...tenant } = row;
      return { identity, tenant: { ...tenant, modules: resolveModules(modules) }, role: "manager" as const, platformAdmin, platformRole, support: { expiresAt } };
    }
    const [row] = await withContext(this.db, { tenantId, identityId }, (tx) =>
      tx.select({ id: tenants.id, name: tenants.name, defaultLocale: tenants.defaultLocale, currency: tenants.currency, role: memberships.role,
        plan: tenants.plan, trialEndsAt: tenants.trialEndsAt, modules: tenants.modules, assistantName: tenants.assistantName, assistantAvatar: tenants.assistantAvatar })
        .from(tenants).innerJoin(memberships, and(eq(memberships.tenantId, tenants.id), eq(memberships.identityId, identityId)))
        .where(eq(tenants.id, tenantId)).limit(1));
    if (!row) return { identity, tenant: null, role: null, platformAdmin, platformRole };
    const { role, modules, ...tenant } = row;
    return { identity, tenant: { ...tenant, modules: resolveModules(modules) }, role, platformAdmin, platformRole };
  }

  // ---- Convites ----
  private async invitation(token: string) {
    const rows = await withContext(this.db, {}, (tx) =>
      tx.execute(sql`SELECT * FROM invitation_by_token(${hashToken(token)})`)) as unknown as {
        id: string; tenant_id: string; tenant_name: string; email: string; role: string;
        expires_at: Date; accepted_at: Date | null; revoked_at: Date | null; contact_id: string | null;
      }[];
    const inv = rows[0];
    if (!inv) throw new NotFoundException({ code: "invitation_not_found" });
    if (inv.accepted_at || inv.revoked_at || new Date(inv.expires_at) < new Date()) throw new GoneException({ code: "invitation_expired" });
    return inv;
  }

  /** O que a tela de convite mostra antes de aceitar. Não revela nada além do próprio convite. */
  async invitationPreview(token: string) {
    const inv = await this.invitation(token);
    const [existing] = await this.db.select({ id: identities.id }).from(identities).where(eq(identities.email, inv.email)).limit(1);
    return { tenantName: inv.tenant_name, email: inv.email, role: inv.role, existingAccount: !!existing };
  }

  /**
   * Aceita o convite: conta nova (nome + senha) ou conta existente (senha dela).
   * Cria o vínculo com o papel do convite e já devolve sessão nessa organização.
   */
  async acceptInvitation(token: string, input: AcceptInvitationInput, ip: string | null) {
    const inv = await this.invitation(token);
    let [identity] = await this.db.select().from(identities).where(eq(identities.email, inv.email)).limit(1);
    if (identity) {
      const ok = identity.passwordHash ? await verify(identity.passwordHash, input.password) : false;
      if (!ok) throw new UnauthorizedException({ code: "invalid_credentials" });
      if (identity.mfaEnabledAt) {
        if (!input.code) throw new UnauthorizedException({ code: "mfa_required" });
        await this.checkMfaCode(identity.id, input.code);
      }
    } else {
      if (!input.name) throw new BadRequestException({ code: "validation_failed", issues: [{ path: "name" }] });
      if (input.password.length < 12) throw new BadRequestException({ code: "validation_failed", issues: [{ path: "password" }] });
      [identity] = await this.db.insert(identities)
        .values({ email: inv.email, name: input.name, passwordHash: await hash(input.password), locale: input.locale })
        .returning();
    }
    const identityId = identity!.id;
    const tenantId = inv.tenant_id;
    await withContext(this.db, { tenantId, identityId }, async (tx) => {
      const [m] = await tx.select().from(memberships)
        .where(and(eq(memberships.tenantId, tenantId), eq(memberships.identityId, identityId))).limit(1);
      if ((!m || m.deactivatedAt || m.role === "requester") && inv.role !== "requester") await assertSeat(tx, tenantId, false);
      if (m) {
        await tx.update(memberships).set({ role: inv.role as never, deactivatedAt: null })
          .where(and(eq(memberships.tenantId, tenantId), eq(memberships.identityId, identityId)));
      } else {
        await tx.insert(memberships).values({ tenantId, identityId, role: inv.role as never });
      }
      const [upd] = await tx.update(invitations).set({ acceptedAt: new Date(), acceptedBy: identityId })
        .where(and(eq(invitations.id, inv.id), isNull(invitations.acceptedAt), isNull(invitations.revokedAt))).returning();
      if (!upd) throw new GoneException({ code: "invitation_expired" });
      // Portal do cliente: liga a pessoa à conta. Sem contato no convite, liga pela mesma e-mail se a pessoa ainda não tem acesso.
      let contactId: string | null = null;
      if (inv.role === "requester") {
        const cond = inv.contact_id ? eq(clientContacts.id, inv.contact_id) : and(eq(clientContacts.email, inv.email), isNull(clientContacts.identityId));
        const [linked] = await tx.update(clientContacts).set({ identityId }).where(cond).returning({ id: clientContacts.id });
        contactId = linked?.id ?? null;
      }
      await this.audit.record(tx, { tenantId, actorType: "user", actorId: identityId, action: "team.invitation_accepted",
        targetType: "invitation", targetId: inv.id, metadata: { role: inv.role, contactId: contactId ?? undefined }, ip });
    });
    const sessionToken = newSessionToken();
    await this.db.insert(sessions).values({ tokenHash: hashToken(sessionToken), identityId, tenantId, expiresAt: new Date(Date.now() + SESSION_TTL_MS) });
    return { token: sessionToken, tenantId };
  }

  // ---- Perfil ----
  async updateProfile(identityId: string, input: ProfileInput) {
    const [row] = await this.db.update(identities).set({ ...input, updatedAt: new Date() }).where(eq(identities.id, identityId))
      .returning({ id: identities.id, email: identities.email, name: identities.name, locale: identities.locale, timezone: identities.timezone });
    return row;
  }

  async changePassword(identityId: string, sessionId: string, input: ChangePasswordInput) {
    const [identity] = await this.db.select().from(identities).where(eq(identities.id, identityId)).limit(1);
    const ok = identity?.passwordHash ? await verify(identity.passwordHash, input.currentPassword) : false;
    if (!ok) throw new UnauthorizedException({ code: "invalid_credentials" });
    await this.db.update(identities).set({ passwordHash: await hash(input.newPassword), mustChangePassword: false, updatedAt: new Date() }).where(eq(identities.id, identityId));
    // Troca de senha encerra as outras sessões da pessoa.
    await this.db.update(sessions).set({ revokedAt: new Date() })
      .where(and(eq(sessions.identityId, identityId), isNull(sessions.revokedAt), sql`${sessions.id} <> ${sessionId}`));
  }

  // ---- MFA (TOTP) ----
  private key() {
    const k = encryptionKey();
    if (!k) throw new ServiceUnavailableException({ code: "mfa_unavailable" });
    return k;
  }

  private async checkPassword(identityId: string, password: string) {
    const [identity] = await this.db.select().from(identities).where(eq(identities.id, identityId)).limit(1);
    const ok = identity?.passwordHash ? await verify(identity.passwordHash, password) : false;
    if (!identity || !ok) throw new UnauthorizedException({ code: "invalid_credentials" });
    return identity;
  }

  /**
   * Confere código TOTP (recusa reuso do mesmo passo) ou código de recuperação (uso único).
   * As duas baixas são condicionais no UPDATE, então duas requisições simultâneas não usam o mesmo código.
   */
  private async checkMfaCode(identityId: string, code: string): Promise<"totp" | "recovery"> {
    const [identity] = await this.db.select().from(identities).where(eq(identities.id, identityId)).limit(1);
    if (!identity?.mfaSecret) throw new UnauthorizedException({ code: "invalid_code" });
    const clean = code.replace(/\s/g, "");
    if (/^\d{6}$/.test(clean)) {
      const step = verifyTotp(open(identity.mfaSecret, this.key()), clean, identity.mfaLastStep);
      if (step != null) {
        const [u] = await this.db.update(identities).set({ mfaLastStep: step })
          .where(and(eq(identities.id, identityId), or(isNull(identities.mfaLastStep), lt(identities.mfaLastStep, step)))).returning({ id: identities.id });
        if (u) return "totp";
      }
      throw new UnauthorizedException({ code: "invalid_code" });
    }
    const h = hashToken(normalizeRecovery(clean));
    if (identity.mfaRecoveryHashes.includes(h)) {
      const [u] = await this.db.update(identities).set({ mfaRecoveryHashes: sql`array_remove(${identities.mfaRecoveryHashes}, ${h})` })
        .where(and(eq(identities.id, identityId), sql`${h} = ANY(${identities.mfaRecoveryHashes})`)).returning({ id: identities.id });
      if (u) return "recovery";
    }
    throw new UnauthorizedException({ code: "invalid_code" });
  }

  /** Segundo passo do login. */
  async verifyMfa(sessionId: string, identityId: string, token: string, code: string, ip: string | null) {
    const [s] = await this.db.select({ mfaPending: sessions.mfaPending }).from(sessions).where(eq(sessions.id, sessionId)).limit(1);
    if (!s?.mfaPending) throw new ConflictException({ code: "mfa_not_pending" });
    await this.checkMfaCode(identityId, code);
    return this.openSession(identityId, token, sessionId, ip);
  }

  private async auditIdentity(tenantId: string | null, identityId: string, action: string, ip: string | null) {
    if (!tenantId) return;
    await withContext(this.db, { tenantId, identityId }, (tx) =>
      this.audit.record(tx, { tenantId, actorType: "user", actorId: identityId, action, targetType: "identity", targetId: identityId, ip }));
  }

  /** Gera o segredo (pendente até a confirmação com um código). Pede a senha de novo. */
  async mfaSetup(identityId: string, password: string) {
    const key = this.key();
    const identity = await this.checkPassword(identityId, password);
    if (identity.mfaEnabledAt) throw new ConflictException({ code: "mfa_already_enabled" });
    const secret = newTotpSecret();
    await this.db.update(identities).set({ mfaPendingSecret: seal(secret, key) }).where(eq(identities.id, identityId));
    return { secret, otpauthUrl: otpauthUrl(secret, identity.email) };
  }

  /** Confirma com o primeiro código e liga o MFA. Os códigos de recuperação aparecem só aqui. */
  async mfaEnable(identityId: string, tenantId: string | null, code: string, ip: string | null) {
    const key = this.key();
    const [identity] = await this.db.select().from(identities).where(eq(identities.id, identityId)).limit(1);
    if (!identity?.mfaPendingSecret) throw new ConflictException({ code: "mfa_setup_required" });
    if (identity.mfaEnabledAt) throw new ConflictException({ code: "mfa_already_enabled" });
    const step = verifyTotp(open(identity.mfaPendingSecret, key), code.replace(/\s/g, ""), null);
    if (step == null) throw new UnauthorizedException({ code: "invalid_code" });
    const recoveryCodes = newRecoveryCodes();
    await this.db.update(identities).set({
      mfaSecret: identity.mfaPendingSecret, mfaPendingSecret: null, mfaEnabledAt: new Date(), mfaLastStep: step,
      mfaRecoveryHashes: recoveryCodes.map((c) => hashToken(normalizeRecovery(c))),
    }).where(eq(identities.id, identityId));
    await this.auditIdentity(tenantId, identityId, "auth.mfa_enabled", ip);
    return { recoveryCodes };
  }

  async mfaDisable(identityId: string, tenantId: string | null, input: MfaDisableInput, ip: string | null) {
    await this.checkPassword(identityId, input.password);
    await this.checkMfaCode(identityId, input.code);
    await this.db.update(identities).set({ mfaSecret: null, mfaPendingSecret: null, mfaEnabledAt: null, mfaLastStep: null, mfaRecoveryHashes: [] })
      .where(eq(identities.id, identityId));
    await this.auditIdentity(tenantId, identityId, "auth.mfa_disabled", ip);
  }

  // ---- Redefinição de senha por link (uso único) ----
  /** "Esqueci a senha". A resposta é a mesma exista a conta ou não. */
  async passwordResetRequest(email: string, ip: string | null) {
    if (!mailConfig()) return { emailEnabled: false };
    const token = newSessionToken();
    const [r] = (await withContext(this.db, {}, (tx) => tx.execute(sql`SELECT * FROM password_reset_request(${email}, ${hashToken(token)})`))) as unknown as
      { identity_id: string; tenant_id: string }[];
    if (r) await withContext(this.db, { tenantId: r.tenant_id }, async (tx) => {
      await queuePasswordReset(tx, { tenantId: r.tenant_id, identityId: r.identity_id, token, expiresAt: new Date(Date.now() + 2 * 3_600_000) });
      await this.audit.record(tx, { tenantId: r.tenant_id, actorType: "system", actorId: null, action: "auth.password_reset_requested", targetType: "identity", targetId: r.identity_id, ip });
    });
    return { emailEnabled: true };
  }

  async passwordResetPeek(token: string) {
    const [r] = await withContext(this.db, {}, (tx) => tx.execute(sql`SELECT password_reset_peek(${hashToken(token)}) AS email`)) as unknown as { email: string | null }[];
    if (!r?.email) throw new GoneException({ code: "reset_invalid" });
    return { email: r.email };
  }

  async passwordResetComplete(token: string, newPassword: string) {
    const passwordHash = await hash(newPassword);
    const [r] = await withContext(this.db, {}, (tx) => tx.execute(sql`SELECT password_reset_consume(${hashToken(token)}) AS id`)) as unknown as { id: string | null }[];
    if (!r?.id) throw new GoneException({ code: "reset_invalid" });
    await this.db.update(identities).set({ passwordHash, mustChangePassword: false, updatedAt: new Date() }).where(eq(identities.id, r.id));
    await this.db.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.identityId, r.id), isNull(sessions.revokedAt)));
  }

  async logout(sessionId: string) {
    await this.db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.id, sessionId));
  }
}
