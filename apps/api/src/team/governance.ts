import { Body, Controller, Get, Header, HttpCode, Injectable, NotFoundException, Param, ParseUUIDPipe, Post } from "@nestjs/common";
import { and, desc, eq, getTableColumns, gt, inArray, isNull, sql } from "drizzle-orm";
import {
  aiApprovals, aiJobs, aiRuns, auditEvents, businessCalendars, calendarHolidays, clientContacts, clientOrgs, contracts, identities, invitations,
  kbArticles, memberships, serviceCategories, slaPolicies, slaTargets, supportAccessGrants, teamMembers, teams, tenants, ticketTypes, ticketAttachments,
  opsStatusPages, ticketMessages, tickets, timeEntries, withContext, type Db, type Tx,
} from "@axion/db";
import { z } from "zod";
import { AuditService } from "../audit/audit.service.js";
import { Ctx, Roles, STAFF, Tenant, type TenantCtx } from "../common/tenant.guard.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { InjectDb } from "../db/db.module.js";

export const grantSchema = z.object({
  hours: z.union([z.literal(1), z.literal(24), z.literal(72), z.literal(168)]),
  reason: z.string().trim().max(500).optional(),
});
type GrantInput = z.infer<typeof grantSchema>;

/** Consentimento para o suporte AXION e exportação dos dados da organização (LGPD). Só o admin da organização. */
@Injectable()
export class GovernanceService {
  constructor(@InjectDb() private readonly db: Db, private readonly audit: AuditService) {}
  private tx<T>(c: TenantCtx, fn: (tx: Tx) => Promise<T>) { return withContext(this.db, { tenantId: c.tenantId, identityId: c.identityId }, fn); }

  grants(c: TenantCtx) {
    return this.tx(c, async (tx) => {
      const rows = await tx.select({ ...getTableColumns(supportAccessGrants), grantedByName: identities.name }).from(supportAccessGrants)
        .innerJoin(identities, eq(identities.id, supportAccessGrants.grantedBy))
        .orderBy(desc(supportAccessGrants.createdAt)).limit(20);
      // quando o suporte entrou (vem da auditoria da própria organização)
      const sessionsUsed = await tx.select({ at: auditEvents.createdAt, actorName: identities.name, grantId: auditEvents.targetId }).from(auditEvents)
        .leftJoin(identities, eq(identities.id, auditEvents.actorId))
        .where(and(eq(auditEvents.action, "support.session_started"), gt(auditEvents.createdAt, sql`now() - interval '180 days'`)))
        .orderBy(desc(auditEvents.createdAt)).limit(50);
      return rows.map((g) => ({ ...g, active: !g.revokedAt && g.expiresAt > new Date(), sessions: sessionsUsed.filter((s) => s.grantId === g.id) }));
    });
  }

  grant(c: TenantCtx, input: GrantInput) {
    return this.tx(c, async (tx) => {
      // uma autorização vigente por vez: a nova substitui a anterior
      await tx.update(supportAccessGrants).set({ revokedAt: new Date(), revokedBy: c.identityId })
        .where(and(isNull(supportAccessGrants.revokedAt), gt(supportAccessGrants.expiresAt, new Date())));
      const [g] = await tx.insert(supportAccessGrants).values({
        tenantId: c.tenantId, grantedBy: c.identityId, reason: input.reason || null, expiresAt: new Date(Date.now() + input.hours * 3_600_000),
      }).returning();
      await this.audit.record(tx, { tenantId: c.tenantId, actorType: "user", actorId: c.identityId, action: "support.access_granted",
        targetType: "support_grant", targetId: g!.id, metadata: { hours: input.hours, reason: input.reason ?? null }, ip: c.ip });
      return g!;
    });
  }

  revoke(c: TenantCtx, id: string) {
    return this.tx(c, async (tx) => {
      const [g] = await tx.update(supportAccessGrants).set({ revokedAt: new Date(), revokedBy: c.identityId })
        .where(and(eq(supportAccessGrants.id, id), isNull(supportAccessGrants.revokedAt))).returning();
      if (!g) throw new NotFoundException({ code: "not_found" });
      await this.audit.record(tx, { tenantId: c.tenantId, actorType: "user", actorId: c.identityId, action: "support.access_revoked",
        targetType: "support_grant", targetId: id, ip: c.ip });
      return g;
    });
  }

  /** Cópia dos dados da organização (portabilidade, LGPD art. 18). Sem segredos: nada de hash de senha, token ou MFA. */
  export(c: TenantCtx) {
    return this.tx(c, async (tx) => {
      const { tokenHash: _t, ...invCols } = getTableColumns(invitations);
      const members = await tx.select({ identityId: memberships.identityId, role: memberships.role, deactivatedAt: memberships.deactivatedAt,
        createdAt: memberships.createdAt, name: identities.name, email: identities.email })
        .from(memberships).innerJoin(identities, eq(identities.id, memberships.identityId));
      const ticketIds = (await tx.select({ id: tickets.id }).from(tickets)).map((t) => t.id);
      const data = {
        format: "axion.export.v1", exportedAt: new Date(),
        tenant: (await tx.select().from(tenants).where(eq(tenants.id, c.tenantId)))[0],
        members,
        invitations: await tx.select(invCols).from(invitations),
        teams: await tx.select().from(teams), teamMembers: await tx.select().from(teamMembers),
        clients: await tx.select().from(clientOrgs), contacts: await tx.select().from(clientContacts), contracts: await tx.select().from(contracts),
        calendars: await tx.select().from(businessCalendars), holidays: await tx.select().from(calendarHolidays),
        slaPolicies: await tx.select().from(slaPolicies), slaTargets: await tx.select().from(slaTargets),
        ticketTypes: await tx.select().from(ticketTypes),
        categories: await tx.select().from(serviceCategories),
        tickets: await tx.select().from(tickets),
        ticketMessages: ticketIds.length ? await tx.select().from(ticketMessages).where(inArray(ticketMessages.ticketId, ticketIds)) : [],
        ticketAttachments: await tx.select().from(ticketAttachments),
        timeEntries: await tx.select().from(timeEntries),
        kbArticles: await tx.select().from(kbArticles),
        aiRuns: await tx.select().from(aiRuns), aiApprovals: await tx.select().from(aiApprovals), aiJobs: await tx.select().from(aiJobs),
        supportGrants: await tx.select().from(supportAccessGrants),
        statusPage: await tx.select().from(opsStatusPages),
        audit: await tx.select().from(auditEvents).where(gt(auditEvents.createdAt, sql`now() - interval '365 days'`)).orderBy(desc(auditEvents.createdAt)),
      };
      await this.audit.record(tx, { tenantId: c.tenantId, actorType: "user", actorId: c.identityId, action: "tenant.data_exported", ip: c.ip,
        metadata: { tickets: data.tickets.length, clients: data.clients.length } });
      return data;
    });
  }
}

const uuid = new ParseUUIDPipe({ version: undefined });

@Controller()
@Tenant(...STAFF)
export class GovernanceController {
  constructor(private readonly svc: GovernanceService) {}

  @Get("support-access") @Roles("admin") grants(@Ctx() c: TenantCtx) { return this.svc.grants(c); }
  @Post("support-access") @Roles("admin")
  grant(@Ctx() c: TenantCtx, @Body(new ZodPipe(grantSchema)) b: GrantInput) { return this.svc.grant(c, b); }
  @Post("support-access/:id/revoke") @Roles("admin") @HttpCode(200)
  revoke(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.revoke(c, id); }

  @Get("tenant/export") @Roles("admin") @Header("Cache-Control", "no-store")
  export(@Ctx() c: TenantCtx) { return this.svc.export(c); }
}
