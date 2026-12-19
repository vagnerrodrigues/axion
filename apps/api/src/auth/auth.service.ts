import { randomBytes, randomUUID } from "node:crypto";
import { ConflictException, ForbiddenException, Injectable, UnauthorizedException } from "@nestjs/common";
import { hash, verify } from "@node-rs/argon2";
import { and, eq } from "drizzle-orm";
import { identities, memberships, sessions, tenants, withContext, type Db } from "@axion/db";
import { insertSlaPolicy, standardSlaPolicy } from "../business/sla-defaults.js";
import { AuditService } from "../audit/audit.service.js";
import { InjectDb } from "../db/db.module.js";
import type { LoginInput, SignupInput } from "./auth.schemas.js";
import { hashToken, newSessionToken } from "./tokens.js";

const SESSION_TTL_MS = Number(process.env.SESSION_TTL_HOURS ?? 12) * 3_600_000;
// Hash fixo usado quando o e-mail não existe, para o tempo de resposta não revelar contas.
const DUMMY_HASH_PROMISE = hash("axion-dummy-password-for-timing");

export type LoginResult =
  | { status: "ok"; token: string; tenantId: string }
  | { status: "select_tenant"; token: string; tenants: { id: string; name: string }[] };

function slugify(name: string): string {
  const base = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "tenant";
  return `${base}-${randomBytes(3).toString("hex")}`;
}

@Injectable()
export class AuthService {
  constructor(@InjectDb() private readonly db: Db, private readonly audit: AuditService) {}

  /** Cria tenant + identidade admin e já devolve uma sessão. */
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

    const mine = await withContext(this.db, { identityId: identity.id }, (tx) =>
      tx.select({ id: tenants.id, name: tenants.name })
        .from(memberships).innerJoin(tenants, eq(tenants.id, memberships.tenantId))
        .where(eq(memberships.identityId, identity.id)));
    if (mine.length === 0) throw new ForbiddenException({ code: "no_tenant" });

    const token = newSessionToken();
    const only = mine.length === 1 ? mine[0]! : null;
    await this.db.insert(sessions).values({
      tokenHash: hashToken(token), identityId: identity.id, tenantId: only?.id ?? null,
      expiresAt: new Date(Date.now() + SESSION_TTL_MS),
    });
    if (!only) return { status: "select_tenant", token, tenants: mine };
    await withContext(this.db, { tenantId: only.id }, (tx) =>
      this.audit.record(tx, { tenantId: only.id, actorType: "user", actorId: identity.id, action: "auth.login", ip }));
    return { status: "ok", token, tenantId: only.id };
  }

  async selectTenant(sessionId: string, identityId: string, tenantId: string, ip: string | null) {
    const [m] = await withContext(this.db, { identityId }, (tx) =>
      tx.select().from(memberships)
        .where(and(eq(memberships.identityId, identityId), eq(memberships.tenantId, tenantId))).limit(1));
    if (!m) throw new ForbiddenException({ code: "not_a_member" });
    await this.db.update(sessions).set({ tenantId }).where(eq(sessions.id, sessionId));
    await withContext(this.db, { tenantId }, (tx) =>
      this.audit.record(tx, { tenantId, actorType: "user", actorId: identityId, action: "auth.login", ip }));
    return { status: "ok" as const, tenantId };
  }

  async me(identityId: string, tenantId: string | null) {
    const [identity] = await this.db
      .select({ id: identities.id, email: identities.email, name: identities.name, locale: identities.locale, timezone: identities.timezone })
      .from(identities).where(eq(identities.id, identityId)).limit(1);
    if (!tenantId) return { identity, tenant: null, role: null };
    const [row] = await withContext(this.db, { tenantId, identityId }, (tx) =>
      tx.select({ id: tenants.id, name: tenants.name, defaultLocale: tenants.defaultLocale, currency: tenants.currency, role: memberships.role })
        .from(tenants).innerJoin(memberships, and(eq(memberships.tenantId, tenants.id), eq(memberships.identityId, identityId)))
        .where(eq(tenants.id, tenantId)).limit(1));
    if (!row) return { identity, tenant: null, role: null };
    const { role, ...tenant } = row;
    return { identity, tenant, role };
  }

  async logout(sessionId: string) {
    await this.db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.id, sessionId));
  }
}
