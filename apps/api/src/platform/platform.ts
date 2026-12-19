import {
  type CanActivate, Body, ConflictException, Controller, type ExecutionContext, ForbiddenException, Get, HttpCode, Injectable,
  Module, NotFoundException, Param, ParseUUIDPipe, Post, Query, Req, UseGuards,
} from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { identities, invitations, memberships, tenants, withContext, type Db } from "@axion/db";
import type { Request } from "express";
import { z } from "zod";
import { AuditService } from "../audit/audit.service.js";
import { Auth, AuthGuard, type AuthContext } from "../auth/auth.guard.js";
import { AuthModule } from "../auth/auth.module.js";
import { slugify } from "../auth/auth.service.js";
import { hashToken, newSessionToken } from "../auth/tokens.js";
import { insertSlaPolicy, standardSlaPolicy } from "../business/sla-defaults.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { InjectDb } from "../db/db.module.js";

const INVITE_TTL_MS = 7 * 24 * 3_600_000;
type Req = Request & { auth?: AuthContext };

/** Só operadores da plataforma (tabela platform_admins). A checagem é no banco, pela mesma função que as consultas usam. */
@Injectable()
export class PlatformGuard implements CanActivate {
  constructor(@InjectDb() private readonly db: Db) {}
  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest<Req>();
    if (!req.auth) return false;
    const [r] = await withContext(this.db, { identityId: req.auth.identityId }, (tx) =>
      tx.execute(sql`SELECT is_platform_admin() AS ok`)) as unknown as { ok: boolean }[];
    if (!r?.ok) throw new ForbiddenException({ code: "not_platform_admin" });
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

interface TenantRow {
  id: string; name: string; slug: string; status: "active" | "suspended"; created_at: Date; suspended_at: Date | null;
  members: string; admins: string; tickets: string; open_tickets: string; tickets_30d: string; ai_runs_30d: string; last_activity: Date | null;
}

@Injectable()
export class PlatformService {
  constructor(@InjectDb() private readonly db: Db, private readonly audit: AuditService) {}

  private asOperator<T>(identityId: string, fn: Parameters<typeof withContext<T>>[2]) {
    return withContext(this.db, { identityId }, fn);
  }

  async tenants(identityId: string) {
    const rows = await this.asOperator(identityId, (tx) => tx.execute(sql`SELECT * FROM platform_tenants()`)) as unknown as TenantRow[];
    return rows.map((r) => ({
      id: r.id, name: r.name, slug: r.slug, status: r.status, createdAt: r.created_at, suspendedAt: r.suspended_at,
      members: Number(r.members), admins: Number(r.admins), tickets: Number(r.tickets), openTickets: Number(r.open_tickets),
      tickets30d: Number(r.tickets_30d), aiRuns30d: Number(r.ai_runs_30d), lastActivity: r.last_activity,
    }));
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
      await this.audit.record(tx, { tenantId, actorType: "user", actorId: identityId, action: "tenant.created", targetType: "tenant", targetId: tenantId, metadata: { platform: true, requestId }, ip });
      await this.audit.record(tx, { tenantId, actorType: "system", actorId: null, action: "sla_policy.created", targetType: "sla_policy", targetId: sla.id, metadata: { standard: true }, ip });
      return { id: requestId, status: "approved", tenantId };
    });
  }

  async reject(identityId: string, requestId: string) {
    const [d] = await this.asOperator(identityId, (tx) =>
      tx.execute(sql`SELECT platform_decide_tenant_request(${requestId}, 'rejected', NULL) AS ok`)) as unknown as { ok: boolean }[];
    if (!d?.ok) throw new NotFoundException({ code: "not_found" });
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
  reject(@Auth() a: AuthContext, @Param("id", uuid) id: string) { return this.svc.reject(a.identityId, id); }
  @Get("tenants/:id/admins") admins(@Auth() a: AuthContext, @Param("id", uuid) id: string) { return this.svc.admins(a.identityId, id); }
  @Post("tenants/:id/suspend") @HttpCode(200)
  suspend(@Auth() a: AuthContext, @Param("id", uuid) id: string, @Req() req: Request) { return this.svc.setStatus(a.identityId, id, "suspended", ipOf(req)); }
  @Post("tenants/:id/reactivate") @HttpCode(200)
  reactivate(@Auth() a: AuthContext, @Param("id", uuid) id: string, @Req() req: Request) { return this.svc.setStatus(a.identityId, id, "active", ipOf(req)); }
}

@Module({ imports: [AuthModule], controllers: [PlatformController], providers: [PlatformService, PlatformGuard] })
export class PlatformModule {}
