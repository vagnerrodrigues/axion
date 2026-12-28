import { BadRequestException, ConflictException, ForbiddenException, Injectable } from "@nestjs/common";
import { hashToken, newSessionToken } from "../auth/tokens.js";
import { and, asc, desc, eq, getTableColumns, gt, gte, ilike, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import {
  businessCalendars, clientContacts, clientOrgs, contracts, identities, invitations, memberships, sessions, slaPolicies, slaTargets, tickets, timeEntries,
  withContext, type Db, type Tx,
} from "@axion/db";
import { AuditService } from "../audit/audit.service.js";
import { mapDbError, notFound } from "../common/errors.js";
import { MANAGERS, type TenantCtx } from "../common/tenant.guard.js";
import { queueInvitation } from "../mail/queue.js";
import { InjectDb } from "../db/db.module.js";
import { insertCalendar, insertSlaPolicy, standardSlaPolicy } from "./sla-defaults.js";
import type { CreateClient, CreateContact, CreateContract, CreateSlaPolicy, LinkRequester, ListContacts, UpdateClient, UpdateContact, UpdateContract, UpdateSlaPolicy } from "./business.schemas.js";

const CLOSED_STATUSES = ["resolved", "closed", "cancelled"] as const;

/** Período corrente de cobrança do contrato, em datas YYYY-MM-DD. */
export function currentPeriod(c: { billingPeriod: string; startsOn: string; endsOn: string | null }, today = new Date()) {
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  if (c.billingPeriod === "contract_total") return { from: c.startsOn, to: c.endsOn ?? iso(today) };
  const months = c.billingPeriod === "monthly" ? 1 : c.billingPeriod === "quarterly" ? 3 : 12;
  const start = new Date(`${c.startsOn}T00:00:00Z`);
  const elapsed = (today.getUTCFullYear() - start.getUTCFullYear()) * 12 + (today.getUTCMonth() - start.getUTCMonth())
    - (today.getUTCDate() < start.getUTCDate() ? 1 : 0);
  const k = Math.max(0, Math.floor(elapsed / months));
  const from = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + k * months, start.getUTCDate()));
  const to = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + (k + 1) * months, start.getUTCDate() - 1));
  return { from: iso(from), to: iso(to) };
}

@Injectable()
export class BusinessService {
  constructor(@InjectDb() private readonly db: Db, private readonly audit: AuditService) {}

  private tx<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>) {
    return withContext(this.db, { tenantId: ctx.tenantId, identityId: ctx.identityId }, fn).catch(mapDbError);
  }

  private log(tx: Tx, ctx: TenantCtx, action: string, targetType: string, targetId: string, metadata?: Record<string, unknown>) {
    return this.audit.record(tx, { tenantId: ctx.tenantId, actorType: "user", actorId: ctx.identityId, action, targetType, targetId, metadata, ip: ctx.ip });
  }

  // ---- Clientes ----
  listClients(ctx: TenantCtx, q?: string) {
    return this.tx(ctx, (tx) => {
      const where: SQL[] = [eq(clientOrgs.tenantId, ctx.tenantId)];
      if (q) where.push(or(ilike(clientOrgs.name, `%${q}%`), ilike(clientOrgs.domain, `%${q}%`), ilike(clientOrgs.taxId, `%${q}%`))!);
      return tx.select().from(clientOrgs).where(and(...where)).orderBy(asc(clientOrgs.name)).limit(200);
    });
  }

  /** SLA é condição comercial: quem define é admin ou gestor. */
  private assertCanSetSla(ctx: TenantCtx, input: { slaPolicyId?: string | null }) {
    if (input.slaPolicyId !== undefined && !MANAGERS.includes(ctx.role)) throw new ForbiddenException({ code: "forbidden" });
  }

  createClient(ctx: TenantCtx, input: CreateClient) {
    this.assertCanSetSla(ctx, input);
    return this.tx(ctx, async (tx) => {
      const [row] = await tx.insert(clientOrgs).values({ ...input, tenantId: ctx.tenantId }).returning();
      await this.log(tx, ctx, "client.created", "client_org", row!.id, { name: row!.name });
      return row!;
    });
  }

  async getClient(ctx: TenantCtx, id: string) {
    return this.tx(ctx, async (tx) => {
      const [client] = await tx.select().from(clientOrgs).where(eq(clientOrgs.id, id)).limit(1);
      if (!client) throw notFound("client_org");
      const contacts = await tx.select({ ...getTableColumns(clientContacts), openTickets: this.openTicketsOf() })
        .from(clientContacts).where(eq(clientContacts.clientOrgId, id)).orderBy(asc(clientContacts.status), asc(clientContacts.name));
      const contractsOf = await tx.select().from(contracts).where(eq(contracts.clientOrgId, id)).orderBy(asc(contracts.code));
      return { ...client, contacts, contracts: contractsOf.map((c) => this.redact(ctx, c)) };
    });
  }

  updateClient(ctx: TenantCtx, id: string, input: UpdateClient) {
    this.assertCanSetSla(ctx, input);
    return this.tx(ctx, async (tx) => {
      const [row] = await tx.update(clientOrgs).set(input).where(eq(clientOrgs.id, id)).returning();
      if (!row) throw notFound("client_org");
      await this.log(tx, ctx, "client.updated", "client_org", id, { fields: Object.keys(input), ...(input.slaPolicyId !== undefined && { slaPolicyId: input.slaPolicyId }) });
      return row;
    });
  }

  createContact(ctx: TenantCtx, clientOrgId: string, input: CreateContact) {
    return this.tx(ctx, async (tx) => {
      const [row] = await tx.insert(clientContacts).values({ ...input, tenantId: ctx.tenantId, clientOrgId }).returning();
      await this.log(tx, ctx, "contact.created", "client_contact", row!.id, { clientOrgId });
      return row!;
    });
  }

  // ---- Pessoas (contatos das empresas) ----
  private openTicketsOf() {
    // colunas qualificadas à mão: sem join, o Drizzle as escreveria sem tabela e o subselect leria as de tickets
    return sql<number>`(SELECT count(*)::int FROM tickets t WHERE t.tenant_id = client_contacts.tenant_id AND t.contact_id = client_contacts.id
      AND t.status NOT IN ('resolved', 'closed', 'cancelled'))`;
  }

  /** Mesma regra de portalStatus, em SQL para a lista (colunas qualificadas à mão, como acima). */
  private portalAccessOf() {
    return sql<"active" | "invited" | "none">`CASE
      WHEN EXISTS (SELECT 1 FROM memberships m WHERE m.tenant_id = client_contacts.tenant_id AND m.identity_id = client_contacts.identity_id
        AND m.deactivated_at IS NULL) THEN 'active'
      WHEN EXISTS (SELECT 1 FROM invitations i WHERE i.tenant_id = client_contacts.tenant_id AND i.contact_id = client_contacts.id
        AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()) THEN 'invited'
      ELSE 'none' END`;
  }

  unlinkedRequesters(ctx: TenantCtx) {
    return this.tx(ctx, (tx) =>
      tx.select({ identityId: memberships.identityId, name: identities.name, email: identities.email,
        deactivatedAt: memberships.deactivatedAt, mfa: sql<boolean>`${identities.mfaEnabledAt} IS NOT NULL` })
        .from(memberships).innerJoin(identities, eq(identities.id, memberships.identityId))
        .where(and(eq(memberships.tenantId, ctx.tenantId), eq(memberships.role, "requester"),
          sql`NOT EXISTS (SELECT 1 FROM client_contacts c WHERE c.tenant_id = memberships.tenant_id AND c.identity_id = memberships.identity_id)`))
        .orderBy(asc(identities.name)));
  }

  /** Vincula a conta a uma empresa, reaproveitando o cadastro da pessoa com o mesmo e-mail se já existir. */
  linkRequester(ctx: TenantCtx, input: LinkRequester) {
    return this.tx(ctx, async (tx) => {
      const [m] = await tx.select({ name: identities.name, email: identities.email }).from(memberships)
        .innerJoin(identities, eq(identities.id, memberships.identityId))
        .where(and(eq(memberships.tenantId, ctx.tenantId), eq(memberships.identityId, input.identityId), eq(memberships.role, "requester"))).limit(1);
      if (!m) throw notFound("member");
      const [org] = await tx.select({ id: clientOrgs.id }).from(clientOrgs).where(eq(clientOrgs.id, input.clientOrgId)).limit(1);
      if (!org) throw new BadRequestException({ code: "invalid_reference" });
      const [linked] = await tx.select({ id: clientContacts.id }).from(clientContacts).where(eq(clientContacts.identityId, input.identityId)).limit(1);
      if (linked) throw new ConflictException({ code: "already_linked" });
      const [same] = await tx.select().from(clientContacts).where(eq(clientContacts.email, m.email)).limit(1).for("update");
      if (same?.identityId) throw new ConflictException({ code: "duplicate" });
      const [row] = same
        ? await tx.update(clientContacts).set({ identityId: input.identityId, clientOrgId: org.id, status: "active" }).where(eq(clientContacts.id, same.id)).returning()
        : await tx.insert(clientContacts).values({ tenantId: ctx.tenantId, clientOrgId: org.id, name: m.name, email: m.email, identityId: input.identityId }).returning();
      await this.log(tx, ctx, "contact.requester_linked", "client_contact", row!.id,
        { clientOrgId: org.id, identityId: input.identityId, ...(same ? { from: same.clientOrgId } : {}) });
      return row!;
    });
  }

  listContacts(ctx: TenantCtx, f: ListContacts) {
    return this.tx(ctx, (tx) => {
      const where: SQL[] = [];
      if (f.status !== "all") where.push(eq(clientContacts.status, f.status));
      if (f.clientId) where.push(eq(clientContacts.clientOrgId, f.clientId));
      if (f.q) where.push(or(ilike(clientContacts.name, `%${f.q}%`), ilike(clientContacts.email, `%${f.q}%`), ilike(clientContacts.phone, `%${f.q}%`), ilike(clientOrgs.name, `%${f.q}%`))!);
      return tx.select({ ...getTableColumns(clientContacts), clientName: clientOrgs.name, openTickets: this.openTicketsOf(), portalAccess: this.portalAccessOf() })
        .from(clientContacts).innerJoin(clientOrgs, eq(clientOrgs.id, clientContacts.clientOrgId))
        .where(and(...where)).orderBy(asc(clientContacts.name)).limit(300);
    });
  }

  getContact(ctx: TenantCtx, id: string) {
    return this.tx(ctx, async (tx) => {
      const [c] = await tx.select({ ...getTableColumns(clientContacts), clientName: clientOrgs.name })
        .from(clientContacts).innerJoin(clientOrgs, eq(clientOrgs.id, clientContacts.clientOrgId)).where(eq(clientContacts.id, id)).limit(1);
      if (!c) throw notFound("client_contact");
      const recent = await tx.select({
        id: tickets.id, number: tickets.number, subject: tickets.subject, status: tickets.status, priority: tickets.priority,
        clientOrgId: tickets.clientOrgId, createdAt: tickets.createdAt,
      }).from(tickets).where(eq(tickets.contactId, id)).orderBy(desc(tickets.createdAt)).limit(30);
      return { ...c, tickets: recent, openTickets: recent.filter((t) => !(CLOSED_STATUSES as readonly string[]).includes(t.status)).length,
        portal: await this.portalStatus(tx, c.id, c.identityId) };
    });
  }

  /** Acesso ao portal: ativo (conta ligada e vínculo ativo), convidado (convite em aberto) ou nenhum. */
  private async portalStatus(tx: Tx, contactId: string, identityId: string | null) {
    if (identityId) {
      const [m] = await tx.select({ deactivatedAt: memberships.deactivatedAt }).from(memberships).where(eq(memberships.identityId, identityId)).limit(1);
      if (m && !m.deactivatedAt) return { status: "active" as const };
    }
    const [inv] = await tx.select({ createdAt: invitations.createdAt, expiresAt: invitations.expiresAt }).from(invitations)
      .where(and(eq(invitations.contactId, contactId), isNull(invitations.acceptedAt), isNull(invitations.revokedAt), gt(invitations.expiresAt, new Date())))
      .orderBy(desc(invitations.createdAt)).limit(1);
    return inv ? { status: "invited" as const, invitedAt: inv.createdAt, expiresAt: inv.expiresAt } : { status: "none" as const };
  }

  /**
   * Convida a pessoa para o portal: gera link de convite (a pessoa cria a própria senha).
   * Um convite em aberto por pessoa: um novo substitui o anterior. O token sai uma única vez.
   */
  invitePortal(ctx: TenantCtx, id: string) {
    return this.tx(ctx, async (tx) => {
      const [c] = await tx.select().from(clientContacts).where(eq(clientContacts.id, id)).limit(1);
      if (!c) throw notFound("client_contact");
      if (!c.email) throw new BadRequestException({ code: "email_required" });
      if (c.status !== "active") throw new ConflictException({ code: "contact_inactive" });
      if ((await this.portalStatus(tx, c.id, c.identityId)).status === "active") throw new ConflictException({ code: "portal_active" });
      const [staff] = await tx.select({ role: memberships.role }).from(memberships).innerJoin(identities, eq(identities.id, memberships.identityId))
        .where(and(eq(identities.email, c.email), isNull(memberships.deactivatedAt))).limit(1);
      if (staff) throw new ConflictException({ code: "already_member" });
      await tx.update(invitations).set({ revokedAt: new Date() })
        .where(and(eq(invitations.email, c.email), isNull(invitations.acceptedAt), isNull(invitations.revokedAt)));
      const token = newSessionToken();
      const [inv] = await tx.insert(invitations).values({
        tenantId: ctx.tenantId, email: c.email, role: "requester", tokenHash: hashToken(token), invitedBy: ctx.identityId,
        expiresAt: new Date(Date.now() + 7 * 24 * 3_600_000), contactId: c.id,
      }).returning({ id: invitations.id, expiresAt: invitations.expiresAt });
      await this.log(tx, ctx, "contact.portal_invited", "client_contact", c.id, { invitationId: inv!.id });
      const emailed = await queueInvitation(tx, { tenantId: ctx.tenantId, invitationId: inv!.id, email: c.email, name: c.name, locale: c.locale, role: "requester", token, expiresAt: inv!.expiresAt });
      return { token, expiresAt: inv!.expiresAt, emailed };
    });
  }

  /** Tira o acesso ao portal: cancela convites, desativa o vínculo e encerra as sessões nesta organização. */
  revokePortal(ctx: TenantCtx, id: string) {
    return this.tx(ctx, async (tx) => {
      const [c] = await tx.select().from(clientContacts).where(eq(clientContacts.id, id)).limit(1);
      if (!c) throw notFound("client_contact");
      await tx.update(invitations).set({ revokedAt: new Date() })
        .where(and(eq(invitations.contactId, c.id), isNull(invitations.acceptedAt), isNull(invitations.revokedAt)));
      if (c.identityId) {
        await tx.update(memberships).set({ deactivatedAt: new Date() })
          .where(and(eq(memberships.identityId, c.identityId), eq(memberships.role, "requester"), isNull(memberships.deactivatedAt)));
        await tx.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.identityId, c.identityId), eq(sessions.tenantId, ctx.tenantId), isNull(sessions.revokedAt)));
      }
      await this.log(tx, ctx, "contact.portal_revoked", "client_contact", c.id);
      return { status: "none" as const };
    });
  }

  updateContact(ctx: TenantCtx, id: string, input: UpdateContact) {
    return this.tx(ctx, async (tx) => {
      if (input.clientOrgId) {
        const [org] = await tx.select({ id: clientOrgs.id }).from(clientOrgs).where(eq(clientOrgs.id, input.clientOrgId)).limit(1);
        if (!org) throw new BadRequestException({ code: "invalid_reference" });
      }
      const [before] = await tx.select({ clientOrgId: clientContacts.clientOrgId }).from(clientContacts).where(eq(clientContacts.id, id)).limit(1);
      if (!before) throw notFound("client_contact");
      const [row] = await tx.update(clientContacts).set(input).where(eq(clientContacts.id, id)).returning();
      const moved = input.clientOrgId && input.clientOrgId !== before.clientOrgId ? { from: before.clientOrgId, to: input.clientOrgId } : undefined;
      await this.log(tx, ctx, moved ? "contact.moved" : "contact.updated", "client_contact", id, { fields: Object.keys(input), ...(moved ?? {}) });
      return row!;
    });
  }

  // ---- Contratos ----
  /** Valores financeiros só para admin/gestor. */
  private redact<T extends Record<string, unknown>>(ctx: TenantCtx, c: T): T {
    if (MANAGERS.includes(ctx.role)) return c;
    const { recurringFee: _a, hourlyRate: _b, overageRate: _c, ...rest } = c as T & { recurringFee?: unknown; hourlyRate?: unknown; overageRate?: unknown };
    return rest as T;
  }

  listContracts(ctx: TenantCtx, clientOrgId?: string) {
    return this.tx(ctx, async (tx) => {
      const rows = await tx.select().from(contracts)
        .where(clientOrgId ? eq(contracts.clientOrgId, clientOrgId) : undefined).orderBy(asc(contracts.code)).limit(500);
      return rows.map((c) => this.redact(ctx, c));
    });
  }

  createContract(ctx: TenantCtx, input: CreateContract) {
    return this.tx(ctx, async (tx) => {
      const [row] = await tx.insert(contracts).values({ ...input, tenantId: ctx.tenantId }).returning();
      await this.log(tx, ctx, "contract.created", "contract", row!.id, { code: row!.code, type: row!.type });
      return row!;
    });
  }

  updateContract(ctx: TenantCtx, id: string, input: UpdateContract) {
    return this.tx(ctx, async (tx) => {
      const [row] = await tx.update(contracts).set(input).where(eq(contracts.id, id)).returning();
      if (!row) throw notFound("contract");
      await this.log(tx, ctx, "contract.updated", "contract", id, { fields: Object.keys(input) });
      return row;
    });
  }

  /** Consumo do período corrente: horas apontadas x incluídas, alerta em 80% e 100%. */
  contractUsage(ctx: TenantCtx, id: string, today = new Date()) {
    return this.tx(ctx, async (tx) => {
      const [c] = await tx.select().from(contracts).where(eq(contracts.id, id)).limit(1);
      if (!c) throw notFound("contract");
      const period = currentPeriod(c, today);
      const [agg] = await tx.select({
        minutes: sql<number>`coalesce(sum(${timeEntries.minutes}), 0)::int`,
        billableMinutes: sql<number>`coalesce(sum(${timeEntries.minutes}) filter (where ${timeEntries.billable}), 0)::int`,
        cost: sql<string>`coalesce(sum(${timeEntries.minutes} * coalesce(${timeEntries.costRate}, 0) / 60.0), 0)::numeric(14,2)::text`,
      }).from(timeEntries)
        .where(and(eq(timeEntries.contractId, id), gte(timeEntries.workDate, period.from), lte(timeEntries.workDate, period.to)));
      const usedHours = (agg?.billableMinutes ?? 0) / 60;
      const included = c.hoursIncluded ? Number(c.hoursIncluded) : null;
      const ratio = included ? usedHours / included : null;
      const alert = ratio === null ? null : ratio >= 1 ? "exceeded" : ratio >= 0.8 ? "warning" : "ok";
      const base = { contractId: id, period, totalHours: (agg?.minutes ?? 0) / 60, billableHours: usedHours, hoursIncluded: included, usageRatio: ratio, alert };
      if (!MANAGERS.includes(ctx.role)) return base;
      const overageHours = included !== null ? Math.max(0, usedHours - included) : 0;
      const revenue = c.type === "time_and_materials"
        ? usedHours * Number(c.hourlyRate ?? 0)
        : Number(c.recurringFee ?? 0) + overageHours * Number(c.overageRate ?? 0);
      const cost = Number(agg?.cost ?? 0);
      return { ...base, revenue: revenue.toFixed(2), cost: cost.toFixed(2), margin: (revenue - cost).toFixed(2), currency: c.currency };
    });
  }

  // ---- SLA ----
  listSlaPolicies(ctx: TenantCtx) {
    return this.tx(ctx, async (tx) => {
      const policies = await tx.select().from(slaPolicies).orderBy(asc(slaPolicies.name));
      const targets = await tx.select().from(slaTargets);
      const calendars = await tx.select({ id: businessCalendars.id, name: businessCalendars.name, timezone: businessCalendars.timezone, hours: businessCalendars.hours }).from(businessCalendars);
      return policies.map((p) => ({
        ...p,
        calendar: calendars.find((c) => c.id === p.calendarId) ?? null,
        targets: targets.filter((t) => t.slaPolicyId === p.id),
      }));
    });
  }

  createSlaPolicy(ctx: TenantCtx, input: CreateSlaPolicy) {
    return this.tx(ctx, async (tx) => {
      const policy = await insertSlaPolicy(tx, ctx.tenantId, input);
      await this.log(tx, ctx, "sla_policy.created", "sla_policy", policy.id, { name: input.name });
      return policy;
    });
  }

  updateSlaPolicy(ctx: TenantCtx, id: string, input: UpdateSlaPolicy) {
    return this.tx(ctx, async (tx) => {
      const [cur] = await tx.select().from(slaPolicies).where(eq(slaPolicies.id, id)).limit(1).for("update");
      if (!cur) throw notFound("sla_policy");
      const { calendar, targets, name, isDefault } = input;
      const patch: Partial<typeof slaPolicies.$inferInsert> = {};
      if (name) patch.name = name;
      if (isDefault) {
        await tx.update(slaPolicies).set({ isDefault: false }).where(eq(slaPolicies.isDefault, true));
        patch.isDefault = true;
      }
      if (calendar === null) patch.calendarId = null;
      else if (calendar) {
        // Calendário só desta política: atualiza no lugar e os feriados ficam. Dividido com outra: cria um novo.
        const shared = cur.calendarId
          ? (await tx.select({ id: slaPolicies.id }).from(slaPolicies).where(eq(slaPolicies.calendarId, cur.calendarId))).length > 1
          : true;
        if (shared) patch.calendarId = await insertCalendar(tx, ctx.tenantId, name ?? cur.name, calendar);
        else await tx.update(businessCalendars).set({ timezone: calendar.timezone, hours: calendar.hours }).where(eq(businessCalendars.id, cur.calendarId!));
      }
      if (Object.keys(patch).length) await tx.update(slaPolicies).set(patch).where(eq(slaPolicies.id, id));
      if (targets) {
        await tx.delete(slaTargets).where(eq(slaTargets.slaPolicyId, id));
        await tx.insert(slaTargets).values(targets.map((t) => ({ ...t, tenantId: ctx.tenantId, slaPolicyId: id })));
      }
      await this.log(tx, ctx, "sla_policy.updated", "sla_policy", id, { name: name ?? cur.name, fields: Object.keys(input), ...(targets && { targets }) });
      return { id };
    });
  }

  /** Cria a política padrão de horário comercial, se a organização ainda não tem padrão. */
  createStandardSla(ctx: TenantCtx, locale: "pt-BR" | "en" | "es") {
    return this.tx(ctx, async (tx) => {
      const [existing] = await tx.select({ id: slaPolicies.id }).from(slaPolicies).where(eq(slaPolicies.isDefault, true)).limit(1);
      if (existing) throw new ConflictException({ code: "default_exists" });
      const policy = await insertSlaPolicy(tx, ctx.tenantId, standardSlaPolicy(locale));
      await this.log(tx, ctx, "sla_policy.created", "sla_policy", policy.id, { name: policy.name, standard: true });
      return policy;
    });
  }
}
