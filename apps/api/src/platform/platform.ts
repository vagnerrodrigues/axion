import {
  type CanActivate, Body, ConflictException, Controller, Delete, type ExecutionContext, ForbiddenException, Get, HttpCode,
  Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res, SetMetadata, UseGuards,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { randomUUID } from "node:crypto";
import { and, desc, eq, gt, isNull, lte, or, sql } from "drizzle-orm";
import { identities, invitations, memberships, platformAnnouncements, platformAuditEvents, sessions, tenants, withContext, type Db } from "@axion/db";
import type { Request, Response } from "express";
import { z } from "zod";
import { AuditService } from "../audit/audit.service.js";
import { Auth, AuthGuard, type AuthContext } from "../auth/auth.guard.js";
import { AuthModule } from "../auth/auth.module.js";
import { slugify } from "../auth/auth.service.js";
import { hashToken, newSessionToken } from "../auth/tokens.js";
import { setSupportCookie } from "../auth/session-cookie.js";
import { insertSlaPolicy, standardSlaPolicy } from "../business/sla-defaults.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { queueInvitation, queuePasswordReset } from "../mail/queue.js";
import { InjectDb } from "../db/db.module.js";
import { MODULE_KEYS, resolveModules } from "./modules.js";
import { AiGateway } from "../ai/ai.gateway.js";

const INVITE_TTL_MS = 7 * 24 * 3_600_000;
type Req = Request & { auth?: AuthContext };

export type PlatformRole = "owner" | "admin" | "support" | "viewer";
const LEVEL: Record<PlatformRole, number> = { viewer: 0, support: 1, admin: 2, owner: 3 };
const MIN_ROLE_KEY = "axion:platformMinRole";
/** Papel mínimo do operador para a rota. Sem anotação: leitura = viewer, escrita = admin. */
export const PlatformMin = (role: PlatformRole) => SetMetadata(MIN_ROLE_KEY, role);

/** Só operadores da plataforma (tabela platform_admins), com papel suficiente. A checagem é no banco. */
@Injectable()
export class PlatformGuard implements CanActivate {
  constructor(@InjectDb() private readonly db: Db, private readonly reflector: Reflector) {}
  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest<Req>();
    if (!req.auth) return false;
    const [r] = await withContext(this.db, { identityId: req.auth.identityId }, (tx) =>
      tx.execute(sql`SELECT platform_role() AS role`)) as unknown as { role: PlatformRole | null }[];
    if (!r?.role) throw new ForbiddenException({ code: "not_platform_admin" });
    const min = this.reflector.getAllAndOverride<PlatformRole | undefined>(MIN_ROLE_KEY, [ctx.getHandler(), ctx.getClass()])
      ?? (["GET", "HEAD"].includes(req.method) ? "viewer" : "admin");
    if (LEVEL[r.role] < LEVEL[min]) throw new ForbiddenException({ code: "platform_role", required: min });
    // Operador com senha inicial troca antes; e o Console exige MFA (PLATFORM_REQUIRE_MFA=false só em teste).
    const [i] = await this.db.select({ must: identities.mustChangePassword, mfa: identities.mfaEnabledAt }).from(identities)
      .where(eq(identities.id, req.auth.identityId)).limit(1);
    if (i?.must) throw new ForbiddenException({ code: "password_change_required" });
    if (process.env.PLATFORM_REQUIRE_MFA !== "false" && !i?.mfa) throw new ForbiddenException({ code: "mfa_setup_required" });
    return true;
  }
}

export const createTenantSchema = z.object({
  name: z.string().trim().min(2).max(120),
  adminEmail: z.email().max(254),
  locale: z.enum(["pt-BR", "en", "es"]).default("pt-BR"),
});
type CreateTenant = z.infer<typeof createTenantSchema>;

const limit = z.number().int().min(0).max(1_000_000).nullable();
export const updateTenantSchema = z.object({
  name: z.string().trim().min(2).max(120),
  defaultLocale: z.enum(["pt-BR", "en", "es"]),
  timezone: z.string().trim().min(1).max(64),
  plan: z.enum(["trial", "starter", "pro", "enterprise"]),
  trialEndsAt: z.iso.datetime({ offset: true }).nullable(),
  maxUsers: limit.refine((v) => v !== 0, "min 1"),
  aiDailyRuns: limit,
  modules: z.partialRecord(z.enum(MODULE_KEYS as [string, ...string[]]), z.boolean()),
  notes: z.string().max(4000).nullable(),
}).partial().refine((v) => Object.keys(v).length > 0, "empty");
type UpdateTenant = z.infer<typeof updateTenantSchema>;

export const adminInviteSchema = z.object({
  email: z.email().max(254),
  role: z.enum(["admin", "manager", "coordinator", "technician", "requester"]).default("admin"),
});
type AdminInvite = z.infer<typeof adminInviteSchema>;

export const announcementSchema = z.object({
  kind: z.enum(["info", "warning", "maintenance"]),
  message: z.object({ "pt-BR": z.string().trim().min(3).max(500), en: z.string().trim().max(500).optional(), es: z.string().trim().max(500).optional() }),
  startsAt: z.iso.datetime({ offset: true }).optional(),
  endsAt: z.iso.datetime({ offset: true }).nullable().optional(),
}).refine((v) => !v.endsAt || new Date(v.endsAt) > new Date(v.startsAt ?? Date.now()), { message: "endsAt", path: ["endsAt"] });
type Announcement = z.infer<typeof announcementSchema>;

const opRole = z.enum(["owner", "admin", "support", "viewer"]);
export const operatorSchema = z.object({ email: z.email().max(254), role: opRole });
export const operatorRoleSchema = z.object({ role: opRole });
const confirmSchema = z.object({ confirmName: z.string().min(1).max(200) });
const scheduleSchema = z.object({ schedule: z.boolean() });
const SUPPORT_SESSION_MAX_MS = 2 * 3_600_000;
const fnError = (code: string) => {
  if (code === "ok") return;
  if (code === "not_found") throw new NotFoundException({ code });
  if (code === "forbidden") throw new ForbiddenException({ code: "platform_role" });
  if (code === "exists") throw new ConflictException({ code });
  throw new ConflictException({ code });
};

interface TenantRow {
  id: string; name: string; slug: string; status: "active" | "suspended"; created_at: Date; suspended_at: Date | null;
  members: string; admins: string; tickets: string; open_tickets: string; tickets_30d: string; ai_runs_30d: string; last_activity: Date | null;
  plan: string; trial_ends_at: Date | null; max_users: number | null;
}
interface DetailRow {
  id: string; name: string; slug: string; status: string; created_at: Date; suspended_at: Date | null; default_locale: string;
  timezone: string; currency: string; plan: string; trial_ends_at: Date | null; max_users: number | null; ai_daily_runs: number | null;
  modules: Record<string, boolean>; platform_notes: string | null; members: string; open_invitations: string; tickets: string;
  open_tickets: string; clients: string; ai_runs_today: string; hours_month: string;
}

@Injectable()
export class PlatformService {
  constructor(@InjectDb() private readonly db: Db, private readonly audit: AuditService, private readonly ai: AiGateway) {}

  /** Auditoria de ações do operador que não pertencem a uma organização. */
  private platformAudit(identityId: string, action: string, targetType: string, targetId: string, metadata: Record<string, unknown>, ip: string | null) {
    return this.asOperator(identityId, (tx) => tx.insert(platformAuditEvents).values({ actorId: identityId, action, targetType, targetId, metadata, ip }));
  }

  // ---- Auditoria global, saúde e avisos ----
  async globalAudit(identityId: string, all: boolean, lim: number) {
    const rows = await this.asOperator(identityId, (tx) => tx.execute(sql`SELECT * FROM platform_audit(${all}, ${lim})`)) as unknown as {
      scope: string; tenant_id: string | null; tenant_name: string | null; actor_type: string; actor_name: string | null; action: string;
      target_type: string | null; target_id: string | null; metadata: unknown; ip: string | null; created_at: Date;
    }[];
    return rows.map((r) => ({
      scope: r.scope, tenant: r.tenant_id ? { id: r.tenant_id, name: r.tenant_name } : null, actorType: r.actor_type, actorName: r.actor_name,
      action: r.action, targetType: r.target_type, targetId: r.target_id, metadata: r.metadata, ip: r.ip, at: r.created_at,
    }));
  }

  async health(identityId: string) {
    const t0 = performance.now();
    const [r] = await this.asOperator(identityId, (tx) => tx.execute(sql`SELECT platform_health() AS h`)) as unknown as { h: Record<string, unknown> }[];
    const dbMs = Math.round((performance.now() - t0) * 10) / 10;
    const mem = process.memoryUsage();
    return {
      checkedAt: new Date(), version: process.env.APP_VERSION ?? null,
      api: { uptimeSeconds: Math.round(process.uptime()), node: process.version, rssBytes: mem.rss, heapUsedBytes: mem.heapUsed },
      db: { latencyMs: dbMs, ...r!.h },
      ai: { enabled: this.ai.enabled, provider: this.ai.provider, model: this.ai.enabled ? this.ai.model : null },
      config: { signupMode: process.env.SIGNUP_MODE ?? "approval", requireMfa: process.env.PLATFORM_REQUIRE_MFA !== "false" },
    };
  }

  announcements(identityId: string) {
    return this.asOperator(identityId, (tx) => tx.select().from(platformAnnouncements).orderBy(desc(platformAnnouncements.createdAt)).limit(50));
  }

  async announce(identityId: string, input: Announcement, ip: string | null) {
    const [a] = await this.asOperator(identityId, (tx) => tx.insert(platformAnnouncements).values({
      kind: input.kind, message: input.message, createdBy: identityId,
      ...(input.startsAt ? { startsAt: new Date(input.startsAt) } : {}), endsAt: input.endsAt ? new Date(input.endsAt) : null,
    }).returning());
    await this.platformAudit(identityId, "platform.announcement_created", "announcement", a!.id, { kind: input.kind, startsAt: a!.startsAt, endsAt: a!.endsAt }, ip);
    return a!;
  }

  async endAnnouncement(identityId: string, id: string, ip: string | null) {
    const [a] = await this.asOperator(identityId, (tx) => tx.update(platformAnnouncements).set({ endedAt: new Date() })
      .where(and(eq(platformAnnouncements.id, id), isNull(platformAnnouncements.endedAt))).returning());
    if (!a) throw new NotFoundException({ code: "not_found" });
    await this.platformAudit(identityId, "platform.announcement_ended", "announcement", id, {}, ip);
    return a;
  }

  private asOperator<T>(identityId: string, fn: Parameters<typeof withContext<T>>[2]) {
    return withContext(this.db, { identityId }, fn);
  }

  async tenants(identityId: string) {
    const rows = await this.asOperator(identityId, (tx) => tx.execute(sql`SELECT * FROM platform_tenants()`)) as unknown as TenantRow[];
    return rows.map((r) => ({
      id: r.id, name: r.name, slug: r.slug, status: r.status, createdAt: r.created_at, suspendedAt: r.suspended_at,
      members: Number(r.members), admins: Number(r.admins), tickets: Number(r.tickets), openTickets: Number(r.open_tickets),
      tickets30d: Number(r.tickets_30d), aiRuns30d: Number(r.ai_runs_30d), lastActivity: r.last_activity,
      plan: r.plan, trialEndsAt: r.trial_ends_at, maxUsers: r.max_users,
    }));
  }

  // ---- Operadores ----
  async operators(identityId: string) {
    const rows = await this.asOperator(identityId, (tx) => tx.execute(sql`SELECT * FROM platform_operators()`)) as unknown as {
      identity_id: string; name: string; email: string; role: PlatformRole; source: "env" | "console"; mfa: boolean; created_at: Date;
    }[];
    return rows.map((r) => ({ identityId: r.identity_id, name: r.name, email: r.email, role: r.role, source: r.source, mfa: r.mfa, since: r.created_at, self: r.identity_id === identityId }));
  }
  async addOperator(identityId: string, email: string, role: PlatformRole, ip: string | null) {
    const [r] = await this.asOperator(identityId, (tx) => tx.execute(sql`SELECT platform_add_operator(${email}, ${role}) AS r`)) as unknown as { r: string }[];
    if (r!.r === "not_found") throw new NotFoundException({ code: "account_not_found" });
    fnError(r!.r);
    await this.platformAudit(identityId, "platform.operator_added", "identity", email, { email, role }, ip);
    return this.operators(identityId);
  }
  async setOperator(identityId: string, target: string, role: PlatformRole | null, ip: string | null) {
    const [r] = await this.asOperator(identityId, (tx) => tx.execute(sql`SELECT platform_set_operator(${target}, ${role}) AS r`)) as unknown as { r: string }[];
    fnError(r!.r);
    await this.platformAudit(identityId, role ? "platform.operator_role_changed" : "platform.operator_removed", "identity", target, { role }, ip);
    return this.operators(identityId);
  }

  // ---- Acesso de suporte (com autorização da organização) ----
  async supportGrant(identityId: string, tenantId: string) {
    const [g] = await this.asOperator(identityId, (tx) => tx.execute(sql`SELECT * FROM platform_support_grant(${tenantId})`)) as unknown as {
      id: string; expires_at: Date; reason: string | null; granted_by_name: string; created_at: Date;
    }[];
    return g ? { id: g.id, expiresAt: g.expires_at, reason: g.reason, grantedBy: g.granted_by_name, createdAt: g.created_at } : null;
  }

  /** Abre a sessão de suporte (somente leitura) até o fim da autorização, no máximo 2 h. Fica na auditoria da organização. */
  async supportSession(identityId: string, tenantId: string, ip: string | null) {
    const g = await this.supportGrant(identityId, tenantId);
    if (!g) throw new ForbiddenException({ code: "no_support_grant" });
    const token = newSessionToken();
    const expiresAt = new Date(Math.min(new Date(g.expiresAt).getTime(), Date.now() + SUPPORT_SESSION_MAX_MS));
    await this.db.insert(sessions).values({ identityId, tenantId, tokenHash: hashToken(token), expiresAt, supportGrantId: g.id });
    await withContext(this.db, { tenantId, identityId }, (tx) => this.audit.record(tx, {
      tenantId, actorType: "user", actorId: identityId, action: "support.session_started", targetType: "support_grant", targetId: g.id,
      metadata: { platform: true, expiresAt }, ip,
    }));
    return { token, expiresAt };
  }

  // ---- Exclusão (LGPD) ----
  async lifecycle(identityId: string, tenantId: string) {
    const [l] = await this.asOperator(identityId, (tx) => tx.execute(sql`SELECT * FROM platform_tenant_lifecycle(${tenantId})`)) as unknown as { deletion_requested_at: Date | null; deletion_requested_by: string | null }[];
    const at = l?.deletion_requested_at ?? null;
    return { deletionRequestedAt: at, deletionRequestedBy: l?.deletion_requested_by ?? null, purgeAfter: at ? new Date(new Date(at).getTime() + 7 * 86_400_000) : null };
  }
  async scheduleDeletion(identityId: string, tenantId: string, schedule: boolean, ip: string | null) {
    const [r] = await this.asOperator(identityId, (tx) => tx.execute(sql`SELECT platform_schedule_deletion(${tenantId}, ${schedule}) AS r`)) as unknown as { r: string }[];
    fnError(r!.r);
    await withContext(this.db, { tenantId, identityId }, (tx) => this.audit.record(tx, {
      tenantId, actorType: "user", actorId: identityId, action: schedule ? "platform.deletion_scheduled" : "platform.deletion_cancelled",
      targetType: "tenant", targetId: tenantId, metadata: { platform: true }, ip,
    }));
    return this.lifecycle(identityId, tenantId);
  }
  async purge(identityId: string, tenantId: string, confirmName: string, ip: string | null) {
    const [r] = await this.asOperator(identityId, (tx) => tx.execute(sql`SELECT platform_purge_tenant(${tenantId}, ${confirmName}) AS r`)) as unknown as { r: string }[];
    fnError(r!.r);
    // A organização e toda a auditoria dela deixaram de existir; fica o registro na auditoria da plataforma.
    await this.platformAudit(identityId, "platform.tenant_purged", "tenant", tenantId, { name: confirmName }, ip);
    return { id: tenantId, purged: true };
  }

  // ---- Detalhe e gestão de uma organização ----
  async detail(identityId: string, tenantId: string) {
    const [r] = await this.asOperator(identityId, (tx) => tx.execute(sql`SELECT * FROM platform_tenant_detail(${tenantId})`)) as unknown as DetailRow[];
    if (!r) throw new NotFoundException({ code: "not_found" });
    return {
      id: r.id, name: r.name, slug: r.slug, status: r.status, createdAt: r.created_at, suspendedAt: r.suspended_at,
      defaultLocale: r.default_locale, timezone: r.timezone, currency: r.currency, plan: r.plan, trialEndsAt: r.trial_ends_at,
      maxUsers: r.max_users, aiDailyRuns: r.ai_daily_runs, modules: resolveModules(r.modules), notes: r.platform_notes,
      support: await this.supportGrant(identityId, tenantId),
      lifecycle: await this.lifecycle(identityId, tenantId),
      usage: {
        members: Number(r.members), openInvitations: Number(r.open_invitations), tickets: Number(r.tickets), openTickets: Number(r.open_tickets),
        clients: Number(r.clients), aiRunsToday: Number(r.ai_runs_today), hoursMonth: Math.round(Number(r.hours_month) * 10) / 10,
      },
    };
  }

  async update(identityId: string, tenantId: string, input: UpdateTenant, ip: string | null) {
    const before = await this.detail(identityId, tenantId);
    await this.asOperator(identityId, (tx) => tx.execute(sql`SELECT platform_update_tenant(${tenantId}, ${JSON.stringify(input)}::jsonb)`));
    // A nota interna não vai para a auditoria do cliente (só registra que mudou).
    const { notes, ...changes } = input;
    const from = Object.fromEntries(Object.keys(changes).map((k) => [k, (before as Record<string, unknown>)[k]]));
    await withContext(this.db, { tenantId, identityId }, (tx) => this.audit.record(tx, {
      tenantId, actorType: "user", actorId: identityId, action: "platform.tenant_updated", targetType: "tenant", targetId: tenantId,
      metadata: { platform: true, from, to: changes, notesChanged: notes !== undefined }, ip,
    }));
    return this.detail(identityId, tenantId);
  }

  async members(identityId: string, tenantId: string) {
    const rows = await this.asOperator(identityId, (tx) => tx.execute(sql`SELECT * FROM platform_tenant_members(${tenantId})`)) as unknown as {
      identity_id: string; name: string; email: string; role: string; deactivated_at: Date | null; mfa: boolean; created_at: Date; last_login: Date | null;
    }[];
    return rows.map((r) => ({ identityId: r.identity_id, name: r.name, email: r.email, role: r.role, active: !r.deactivated_at, mfa: r.mfa, since: r.created_at, lastLogin: r.last_login }));
  }

  async auditLog(identityId: string, tenantId: string, lim: number) {
    const rows = await this.asOperator(identityId, (tx) => tx.execute(sql`SELECT * FROM platform_tenant_audit(${tenantId}, ${lim})`)) as unknown as {
      id: string; actor_type: string; actor_name: string | null; action: string; target_type: string | null; target_id: string | null; metadata: unknown; created_at: Date;
    }[];
    return rows.map((r) => ({ id: String(r.id), actorType: r.actor_type, actorName: r.actor_name, action: r.action, targetType: r.target_type, targetId: r.target_id, metadata: r.metadata, at: r.created_at }));
  }

  private async assertTenant(identityId: string, tenantId: string) { await this.detail(identityId, tenantId); }

  async invitations(identityId: string, tenantId: string) {
    await this.assertTenant(identityId, tenantId);
    return withContext(this.db, { tenantId, identityId }, (tx) =>
      tx.select({ id: invitations.id, email: invitations.email, role: invitations.role, expiresAt: invitations.expiresAt, createdAt: invitations.createdAt })
        .from(invitations)
        .where(and(eq(invitations.tenantId, tenantId), isNull(invitations.acceptedAt), isNull(invitations.revokedAt), gt(invitations.expiresAt, new Date())))
        .orderBy(desc(invitations.createdAt)).limit(100));
  }

  /** Gera (ou regenera) o convite de uma pessoa: o convite aberto anterior para o mesmo e-mail é revogado. */
  async invite(identityId: string, tenantId: string, input: AdminInvite, ip: string | null) {
    await this.assertTenant(identityId, tenantId);
    const token = newSessionToken();
    const inv = await withContext(this.db, { tenantId, identityId }, async (tx) => {
      await tx.update(invitations).set({ revokedAt: new Date() })
        .where(and(eq(invitations.tenantId, tenantId), eq(invitations.email, input.email), isNull(invitations.acceptedAt), isNull(invitations.revokedAt)));
      const [i] = await tx.insert(invitations).values({
        tenantId, email: input.email, role: input.role, tokenHash: hashToken(token), invitedBy: null, expiresAt: new Date(Date.now() + INVITE_TTL_MS),
      }).returning({ id: invitations.id, expiresAt: invitations.expiresAt });
      await this.audit.record(tx, { tenantId, actorType: "user", actorId: identityId, action: "platform.invitation_created", targetType: "invitation", targetId: i!.id, metadata: { platform: true, email: input.email, role: input.role }, ip });
      const emailed = await queueInvitation(tx, { tenantId, invitationId: i!.id, email: input.email, role: input.role, token, expiresAt: i!.expiresAt });
      return { ...i!, emailed };
    });
    return { id: inv.id, email: input.email, role: input.role, token, expiresAt: inv.expiresAt, emailed: inv.emailed };
  }

  async resetMfa(identityId: string, tenantId: string, target: string, ip: string | null) {
    const [r] = await this.asOperator(identityId, (tx) => tx.execute(sql`SELECT platform_reset_mfa(${tenantId}, ${target}) AS ok`)) as unknown as { ok: boolean }[];
    if (!r?.ok) throw new NotFoundException({ code: "not_found" });
    await withContext(this.db, { tenantId, identityId }, (tx) => this.audit.record(tx, {
      tenantId, actorType: "user", actorId: identityId, action: "platform.mfa_reset", targetType: "identity", targetId: target, metadata: { platform: true }, ip,
    }));
    return { identityId: target, mfa: false };
  }

  /** Link de redefinição (24 h, uso único). O token volta só aqui; o banco guarda o hash. */
  async passwordReset(identityId: string, tenantId: string, target: string, ip: string | null) {
    const token = newSessionToken();
    const [r] = await this.asOperator(identityId, (tx) =>
      tx.execute(sql`SELECT platform_create_password_reset(${tenantId}, ${target}, ${hashToken(token)}) AS ok`)) as unknown as { ok: boolean }[];
    if (!r?.ok) throw new NotFoundException({ code: "not_found" });
    await withContext(this.db, { tenantId, identityId }, (tx) => this.audit.record(tx, {
      tenantId, actorType: "user", actorId: identityId, action: "platform.password_reset_link", targetType: "identity", targetId: target, metadata: { platform: true }, ip,
    }));
    const expiresAt = new Date(Date.now() + 24 * 3_600_000);
    const emailed = await withContext(this.db, { tenantId, identityId }, (tx) => queuePasswordReset(tx, { tenantId, identityId: target, token, expiresAt }));
    return { identityId: target, token, expiresAt, emailed };
  }

  async admins(identityId: string, tenantId: string) {
    const rows = await this.asOperator(identityId, (tx) =>
      tx.execute(sql`SELECT * FROM platform_tenant_admins(${tenantId})`)) as unknown as { identity_id: string; name: string; email: string; mfa: boolean; created_at: Date }[];
    return rows.map((r) => ({ identityId: r.identity_id, name: r.name, email: r.email, mfa: r.mfa, since: r.created_at }));
  }

  async setStatus(identityId: string, tenantId: string, status: "active" | "suspended", ip: string | null) {
    const [r] = await this.asOperator(identityId, (tx) =>
      tx.execute(sql`SELECT platform_set_tenant_status(${tenantId}, ${status}) AS ok`)) as unknown as { ok: boolean }[];
    if (!r?.ok) throw new NotFoundException({ code: "not_found" });
    await withContext(this.db, { tenantId, identityId }, (tx) => this.audit.record(tx, {
      tenantId, actorType: "user", actorId: identityId, action: status === "suspended" ? "platform.tenant_suspended" : "platform.tenant_reactivated",
      targetType: "tenant", targetId: tenantId, metadata: { platform: true }, ip,
    }));
    return { id: tenantId, status };
  }

  // ---- Solicitações de organização ----
  async requests(identityId: string, status: string | undefined) {
    const st = status && ["pending", "approved", "rejected"].includes(status) ? status : null;
    const rows = await this.asOperator(identityId, (tx) => tx.execute(sql`SELECT * FROM platform_tenant_requests(${st})`)) as unknown as {
      id: string; organization_name: string; locale: string; status: string; created_at: Date; decided_at: Date | null;
      requester_id: string; requester_name: string; requester_email: string; created_tenant_id: string | null;
    }[];
    return rows.map((r) => ({
      id: r.id, organizationName: r.organization_name, locale: r.locale, status: r.status, createdAt: r.created_at, decidedAt: r.decided_at,
      requester: { id: r.requester_id, name: r.requester_name, email: r.requester_email }, tenantId: r.created_tenant_id,
    }));
  }

  /** Aprova: cria a organização com SLA padrão e quem pediu como admin. Tudo numa transação; o pedido só fecha se ainda estava pendente. */
  async approve(identityId: string, requestId: string, ip: string | null) {
    const tenantId = randomUUID();
    return withContext(this.db, { tenantId, identityId }, async (tx) => {
      const [req] = await tx.execute(sql`SELECT * FROM platform_pending_request(${requestId})`) as unknown as { identity_id: string; organization_name: string; locale: "pt-BR" | "en" | "es" }[];
      if (!req) throw new NotFoundException({ code: "not_found" });
      await tx.insert(tenants).values({ id: tenantId, name: req.organization_name, slug: slugify(req.organization_name), defaultLocale: req.locale });
      await tx.insert(memberships).values({ tenantId, identityId: req.identity_id, role: "admin" });
      const sla = await insertSlaPolicy(tx, tenantId, standardSlaPolicy(req.locale));
      const [d] = await tx.execute(sql`SELECT platform_decide_tenant_request(${requestId}, 'approved', ${tenantId}) AS ok`) as unknown as { ok: boolean }[];
      if (!d?.ok) throw new ConflictException({ code: "already_decided" });
      await tx.insert(platformAuditEvents).values({ actorId: identityId, action: "platform.request_approved", targetType: "tenant_request", targetId: requestId, metadata: { tenantId, organizationName: req.organization_name }, ip });
      await this.audit.record(tx, { tenantId, actorType: "user", actorId: identityId, action: "tenant.created", targetType: "tenant", targetId: tenantId, metadata: { platform: true, requestId }, ip });
      await this.audit.record(tx, { tenantId, actorType: "system", actorId: null, action: "sla_policy.created", targetType: "sla_policy", targetId: sla.id, metadata: { standard: true }, ip });
      return { id: requestId, status: "approved", tenantId };
    });
  }

  async reject(identityId: string, requestId: string, ip: string | null) {
    const [d] = await this.asOperator(identityId, (tx) =>
      tx.execute(sql`SELECT platform_decide_tenant_request(${requestId}, 'rejected', NULL) AS ok`)) as unknown as { ok: boolean }[];
    if (!d?.ok) throw new NotFoundException({ code: "not_found" });
    await this.platformAudit(identityId, "platform.request_rejected", "tenant_request", requestId, {}, ip);
    return { id: requestId, status: "rejected" };
  }

  /** Cria a organização (com SLA padrão) e um convite de admin para o cliente. O link volta uma vez. */
  async create(identityId: string, input: CreateTenant, ip: string | null) {
    const tenantId = randomUUID();
    const token = newSessionToken();
    const inv = await withContext(this.db, { tenantId, identityId }, async (tx) => {
      await tx.insert(tenants).values({ id: tenantId, name: input.name, slug: slugify(input.name), defaultLocale: input.locale });
      const sla = await insertSlaPolicy(tx, tenantId, standardSlaPolicy(input.locale));
      const [i] = await tx.insert(invitations).values({
        tenantId, email: input.adminEmail, role: "admin", tokenHash: hashToken(token), invitedBy: null,
        expiresAt: new Date(Date.now() + INVITE_TTL_MS),
      }).returning({ id: invitations.id, expiresAt: invitations.expiresAt });
      await this.audit.record(tx, { tenantId, actorType: "user", actorId: identityId, action: "tenant.created", targetType: "tenant", targetId: tenantId, metadata: { platform: true, adminEmail: input.adminEmail }, ip });
      await this.audit.record(tx, { tenantId, actorType: "system", actorId: null, action: "sla_policy.created", targetType: "sla_policy", targetId: sla.id, metadata: { standard: true }, ip });
      await queueInvitation(tx, { tenantId, invitationId: i!.id, email: input.adminEmail, role: "admin", token, expiresAt: i!.expiresAt });
      return i!;
    }).catch((e) => {
      if ((e as { cause?: { code?: string } }).cause?.code === "23505") throw new ConflictException({ code: "duplicate" });
      throw e;
    });
    return { id: tenantId, name: input.name, adminEmail: input.adminEmail, inviteToken: token, inviteExpiresAt: inv.expiresAt };
  }
}

const uuid = new ParseUUIDPipe({ version: undefined });
const ipOf = (req: Request) => req.ip ?? null;

@Controller("platform")
@UseGuards(AuthGuard, PlatformGuard)
export class PlatformController {
  constructor(private readonly svc: PlatformService) {}

  @Get("tenants") list(@Auth() a: AuthContext) { return this.svc.tenants(a.identityId); }
  @Post("tenants")
  create(@Auth() a: AuthContext, @Body(new ZodPipe(createTenantSchema)) b: CreateTenant, @Req() req: Request) { return this.svc.create(a.identityId, b, ipOf(req)); }
  @Get("requests") requests(@Auth() a: AuthContext, @Query("status") status?: string) { return this.svc.requests(a.identityId, status); }
  @Post("requests/:id/approve") @HttpCode(200)
  approve(@Auth() a: AuthContext, @Param("id", uuid) id: string, @Req() req: Request) { return this.svc.approve(a.identityId, id, ipOf(req)); }
  @Post("requests/:id/reject") @HttpCode(200)
  reject(@Auth() a: AuthContext, @Param("id", uuid) id: string, @Req() req: Request) { return this.svc.reject(a.identityId, id, ipOf(req)); }
  @Get("audit")
  globalAudit(@Auth() a: AuthContext, @Query("all") all?: string, @Query("limit") l?: string) {
    return this.svc.globalAudit(a.identityId, all === "1" || all === "true", Math.min(Number(l) || 100, 500));
  }
  @Get("health") health(@Auth() a: AuthContext) { return this.svc.health(a.identityId); }
  @Get("announcements") announcements(@Auth() a: AuthContext) { return this.svc.announcements(a.identityId); }
  @Post("announcements")
  announce(@Auth() a: AuthContext, @Body(new ZodPipe(announcementSchema)) b: Announcement, @Req() req: Request) { return this.svc.announce(a.identityId, b, ipOf(req)); }
  @Post("announcements/:id/end") @HttpCode(200)
  endAnnouncement(@Auth() a: AuthContext, @Param("id", uuid) id: string, @Req() req: Request) { return this.svc.endAnnouncement(a.identityId, id, ipOf(req)); }
  @Get("tenants/:id") detail(@Auth() a: AuthContext, @Param("id", uuid) id: string) { return this.svc.detail(a.identityId, id); }
  @Patch("tenants/:id")
  update(@Auth() a: AuthContext, @Param("id", uuid) id: string, @Body(new ZodPipe(updateTenantSchema)) b: UpdateTenant, @Req() req: Request) {
    return this.svc.update(a.identityId, id, b, ipOf(req));
  }
  @Get("tenants/:id/members") members(@Auth() a: AuthContext, @Param("id", uuid) id: string) { return this.svc.members(a.identityId, id); }
  @Get("tenants/:id/audit")
  audit(@Auth() a: AuthContext, @Param("id", uuid) id: string, @Query("limit") l?: string) { return this.svc.auditLog(a.identityId, id, Math.min(Number(l) || 100, 500)); }
  @Get("tenants/:id/invitations") invites(@Auth() a: AuthContext, @Param("id", uuid) id: string) { return this.svc.invitations(a.identityId, id); }
  @Post("tenants/:id/invitations") @PlatformMin("support")
  invite(@Auth() a: AuthContext, @Param("id", uuid) id: string, @Body(new ZodPipe(adminInviteSchema)) b: AdminInvite, @Req() req: Request) {
    return this.svc.invite(a.identityId, id, b, ipOf(req));
  }
  @Post("tenants/:id/members/:identityId/reset-mfa") @HttpCode(200) @PlatformMin("support")
  resetMfa(@Auth() a: AuthContext, @Param("id", uuid) id: string, @Param("identityId", uuid) who: string, @Req() req: Request) {
    return this.svc.resetMfa(a.identityId, id, who, ipOf(req));
  }
  @Post("tenants/:id/members/:identityId/password-reset") @HttpCode(200) @PlatformMin("support")
  pwReset(@Auth() a: AuthContext, @Param("id", uuid) id: string, @Param("identityId", uuid) who: string, @Req() req: Request) {
    return this.svc.passwordReset(a.identityId, id, who, ipOf(req));
  }
  @Get("operators") operators(@Auth() a: AuthContext) { return this.svc.operators(a.identityId); }
  @Post("operators") @PlatformMin("owner")
  addOperator(@Auth() a: AuthContext, @Body(new ZodPipe(operatorSchema)) b: z.infer<typeof operatorSchema>, @Req() req: Request) {
    return this.svc.addOperator(a.identityId, b.email, b.role, ipOf(req));
  }
  @Patch("operators/:identityId") @PlatformMin("owner")
  setOperator(@Auth() a: AuthContext, @Param("identityId", uuid) who: string, @Body(new ZodPipe(operatorRoleSchema)) b: z.infer<typeof operatorRoleSchema>, @Req() req: Request) {
    return this.svc.setOperator(a.identityId, who, b.role, ipOf(req));
  }
  @Delete("operators/:identityId") @PlatformMin("owner")
  removeOperator(@Auth() a: AuthContext, @Param("identityId", uuid) who: string, @Req() req: Request) {
    return this.svc.setOperator(a.identityId, who, null, ipOf(req));
  }
  @Post("tenants/:id/support-session") @PlatformMin("support") @HttpCode(200)
  async supportSession(@Auth() a: AuthContext, @Param("id", uuid) id: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const s = await this.svc.supportSession(a.identityId, id, ipOf(req));
    setSupportCookie(res, s.token, new Date(s.expiresAt).getTime() - Date.now());
    return s;
  }
  @Post("tenants/:id/deletion") @HttpCode(200)
  deletion(@Auth() a: AuthContext, @Param("id", uuid) id: string, @Body(new ZodPipe(scheduleSchema)) b: { schedule: boolean }, @Req() req: Request) {
    return this.svc.scheduleDeletion(a.identityId, id, b.schedule, ipOf(req));
  }
  @Post("tenants/:id/purge") @PlatformMin("owner") @HttpCode(200)
  purge(@Auth() a: AuthContext, @Param("id", uuid) id: string, @Body(new ZodPipe(confirmSchema)) b: { confirmName: string }, @Req() req: Request) {
    return this.svc.purge(a.identityId, id, b.confirmName, ipOf(req));
  }
  @Get("tenants/:id/admins") admins(@Auth() a: AuthContext, @Param("id", uuid) id: string) { return this.svc.admins(a.identityId, id); }
  @Post("tenants/:id/suspend") @HttpCode(200)
  suspend(@Auth() a: AuthContext, @Param("id", uuid) id: string, @Req() req: Request) { return this.svc.setStatus(a.identityId, id, "suspended", ipOf(req)); }
  @Post("tenants/:id/reactivate") @HttpCode(200)
  reactivate(@Auth() a: AuthContext, @Param("id", uuid) id: string, @Req() req: Request) { return this.svc.setStatus(a.identityId, id, "active", ipOf(req)); }
}

/** Público (inclusive na tela de login): avisos vigentes e manutenções que começam nas próximas 72 h. */
@Controller("announcements")
export class AnnouncementsController {
  constructor(@InjectDb() private readonly db: Db) {}
  @Get()
  active() {
    const soon = new Date(Date.now() + 72 * 3_600_000);
    return withContext(this.db, {}, (tx) => tx.select({
      id: platformAnnouncements.id, kind: platformAnnouncements.kind, message: platformAnnouncements.message,
      startsAt: platformAnnouncements.startsAt, endsAt: platformAnnouncements.endsAt,
    }).from(platformAnnouncements).where(and(
      isNull(platformAnnouncements.endedAt),
      or(isNull(platformAnnouncements.endsAt), gt(platformAnnouncements.endsAt, new Date())),
      or(lte(platformAnnouncements.startsAt, new Date()), and(eq(platformAnnouncements.kind, "maintenance"), lte(platformAnnouncements.startsAt, soon))),
    )).orderBy(platformAnnouncements.startsAt).limit(5));
  }
}

@Module({ imports: [AuthModule], controllers: [PlatformController, AnnouncementsController], providers: [PlatformService, PlatformGuard, AiGateway] })
export class PlatformModule {}
