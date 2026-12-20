import { BadRequestException, ConflictException, Injectable } from "@nestjs/common";
import { and, asc, desc, eq, inArray, isNull, lt, notInArray, sql, type SQL } from "drizzle-orm";
import {
  businessCalendars, calendarHolidays, catalogItems, clientContacts, clientOrgs, contracts, identities, problemTickets, problems, ticketApprovals, memberCosts, slaPolicies, slaTargets, ticketMessages, tickets, timeEntries,
  withContext, type Db, type Tx,
} from "@axion/db";
import { AuditService } from "../audit/audit.service.js";
import { mapDbError, notFound } from "../common/errors.js";
import type { TenantCtx } from "../common/tenant.guard.js";
import { InjectDb } from "../db/db.module.js";
import { computeDueDates, type Calendar, type WeekHours } from "./sla.js";
import type { CreateMessage, CreateTicket, CreateTimeEntry, ListTickets, UpdateTicket } from "./tickets.schemas.js";

const CLOSED = ["resolved", "closed", "cancelled"] as const;
const PAUSED = ["pending_customer", "pending_vendor", "on_hold"] as const;
const isPaused = (s: string) => (PAUSED as readonly string[]).includes(s);
const isClosed = (s: string) => (CLOSED as readonly string[]).includes(s);

@Injectable()
export class TicketsService {
  constructor(@InjectDb() private readonly db: Db, private readonly audit: AuditService) {}

  private tx<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>) {
    return withContext(this.db, { tenantId: ctx.tenantId, identityId: ctx.identityId }, fn).catch(mapDbError);
  }

  private log(tx: Tx, ctx: TenantCtx, action: string, targetId: string, metadata?: Record<string, unknown>) {
    return this.audit.record(tx, { tenantId: ctx.tenantId, actorType: "user", actorId: ctx.identityId, action, targetType: "ticket", targetId, metadata, ip: ctx.ip });
  }

  /** Política: a do contrato, senão a padrão do tenant. Devolve meta da prioridade e calendário. */
  private async resolveSla(tx: Tx, contractId: string | null | undefined, priority: string) {
    let policyId: string | null = null;
    if (contractId) {
      const [c] = await tx.select({ slaPolicyId: contracts.slaPolicyId }).from(contracts).where(eq(contracts.id, contractId)).limit(1);
      if (!c) throw new BadRequestException({ code: "invalid_reference", field: "contractId" });
      policyId = c.slaPolicyId;
    }
    if (!policyId) {
      const [d] = await tx.select({ id: slaPolicies.id }).from(slaPolicies).where(eq(slaPolicies.isDefault, true)).limit(1);
      policyId = d?.id ?? null;
    }
    if (!policyId) return { policyId: null, target: null, calendar: null };
    const [policy] = await tx.select().from(slaPolicies).where(eq(slaPolicies.id, policyId)).limit(1);
    const [target] = await tx.select().from(slaTargets)
      .where(and(eq(slaTargets.slaPolicyId, policyId), eq(slaTargets.priority, priority as "medium"))).limit(1);
    let calendar: Calendar | null = null;
    if (policy?.calendarId) {
      const [cal] = await tx.select().from(businessCalendars).where(eq(businessCalendars.id, policy.calendarId)).limit(1);
      const hol = await tx.select({ day: calendarHolidays.day }).from(calendarHolidays).where(eq(calendarHolidays.calendarId, policy.calendarId));
      if (cal) calendar = { timezone: cal.timezone, hours: cal.hours as WeekHours, holidays: hol.map((h) => String(h.day)) };
    }
    return { policyId, target: target ?? null, calendar };
  }

  /** Empresa da pessoa solicitante (Empresas > Pessoas). */
  private async contactOrg(tx: Tx, contactId: string) {
    const [c] = await tx.select({ clientOrgId: clientContacts.clientOrgId }).from(clientContacts).where(eq(clientContacts.id, contactId)).limit(1);
    if (!c) throw new BadRequestException({ code: "invalid_reference", field: "contactId" });
    return c.clientOrgId;
  }

  create(ctx: TenantCtx, input: CreateTicket) {
    return this.tx(ctx, (tx) => this.createInTx(tx, ctx, input));
  }

  /** Abre o chamado dentro de uma transação já aberta (ex.: requisição do catálogo com aprovação). */
  async createInTx(tx: Tx, ctx: TenantCtx, input: CreateTicket,
    extra: { catalogItemId?: string; customFields?: Record<string, unknown>; approvalStatus?: "none" | "pending" } = {}) {
    let clientOrgId = input.clientOrgId;
    if (input.contactId) {
      const org = await this.contactOrg(tx, input.contactId);
      if (clientOrgId && clientOrgId !== org) throw new BadRequestException({ code: "contact_client_mismatch" });
      clientOrgId = org;
    }
    if (input.contractId && !clientOrgId) {
      const [c] = await tx.select({ clientOrgId: contracts.clientOrgId }).from(contracts).where(eq(contracts.id, input.contractId)).limit(1);
      clientOrgId = c?.clientOrgId;
    }
    const sla = await this.resolveSla(tx, input.contractId, input.priority);
    const now = new Date();
    const due = computeDueDates(now, sla.target, sla.calendar);
    const [row] = await tx.insert(tickets).values({
      ...input, ...extra, clientOrgId, tenantId: ctx.tenantId, status: input.assigneeId ? "open" : "new",
      slaPolicyId: sla.policyId, firstResponseDueAt: due.firstResponseDueAt, resolutionDueAt: due.resolutionDueAt,
      createdByType: "user", createdById: ctx.identityId, createdAt: now,
    }).returning();
    await this.log(tx, ctx, "ticket.created", row!.id, { number: row!.number, priority: row!.priority, channel: row!.channel });
    return row!;
  }

  list(ctx: TenantCtx, f: ListTickets) {
    return this.tx(ctx, async (tx) => {
      const where: SQL[] = [eq(tickets.tenantId, ctx.tenantId)];
      if (f.status === "active") where.push(notInArray(tickets.status, [...CLOSED]));
      else if (f.status) where.push(eq(tickets.status, f.status));
      if (f.priority) where.push(eq(tickets.priority, f.priority));
      if (f.assignee === "me") where.push(eq(tickets.assigneeId, ctx.identityId));
      else if (f.assignee === "none") where.push(isNull(tickets.assigneeId));
      else if (f.assignee) where.push(eq(tickets.assigneeId, f.assignee));
      if (f.clientId) where.push(eq(tickets.clientOrgId, f.clientId));
      if (f.contactId) where.push(eq(tickets.contactId, f.contactId));
      if (f.contractId) where.push(eq(tickets.contractId, f.contractId));
      if (f.q) {
        const n = /^#?(\d+)$/.exec(f.q);
        where.push(n ? eq(tickets.number, Number(n[1])) : sql`${tickets.search} @@ plainto_tsquery('simple', ${f.q})`);
      }
      if (f.before) where.push(lt(tickets.createdAt, new Date(f.before)));
      const rows = await tx.select({
        id: tickets.id, number: tickets.number, subject: tickets.subject, status: tickets.status, priority: tickets.priority,
        type: tickets.type, channel: tickets.channel, clientOrgId: tickets.clientOrgId, assigneeId: tickets.assigneeId,
        contactId: tickets.contactId, clientName: clientOrgs.name, contactName: clientContacts.name,
        teamId: tickets.teamId, contractId: tickets.contractId, resolutionDueAt: tickets.resolutionDueAt,
        firstResponseDueAt: tickets.firstResponseDueAt, firstRespondedAt: tickets.firstRespondedAt,
        resolutionBreached: tickets.resolutionBreached, firstResponseBreached: tickets.firstResponseBreached,
        tags: tickets.tags, createdAt: tickets.createdAt, updatedAt: tickets.updatedAt, version: tickets.version,
      }).from(tickets)
        .leftJoin(clientOrgs, eq(clientOrgs.id, tickets.clientOrgId))
        .leftJoin(clientContacts, eq(clientContacts.id, tickets.contactId))
        .where(and(...where)).orderBy(desc(tickets.createdAt)).limit(f.limit);
      const last = rows.at(-1);
      return { items: rows, nextBefore: rows.length === f.limit && last ? last.createdAt.toISOString() : null };
    });
  }

  get(ctx: TenantCtx, id: string) {
    return this.tx(ctx, async (tx) => {
      const [t] = await tx.select().from(tickets).where(eq(tickets.id, id)).limit(1);
      if (!t) throw notFound("ticket");
      const messages = await tx.select().from(ticketMessages).where(eq(ticketMessages.ticketId, id)).orderBy(asc(ticketMessages.createdAt));
      const time = await tx.select().from(timeEntries).where(eq(timeEntries.ticketId, id)).orderBy(asc(timeEntries.createdAt));
      const [client] = t.clientOrgId ? await tx.select({ id: clientOrgs.id, name: clientOrgs.name }).from(clientOrgs).where(eq(clientOrgs.id, t.clientOrgId)) : [];
      const [contact] = t.contactId ? await tx.select({ id: clientContacts.id, name: clientContacts.name, email: clientContacts.email, phone: clientContacts.phone,
        jobTitle: clientContacts.jobTitle, isVip: clientContacts.isVip, clientOrgId: clientContacts.clientOrgId }).from(clientContacts).where(eq(clientContacts.id, t.contactId)) : [];
      const { search: _s, ...ticket } = t as typeof t & { search?: unknown };
      const approvals = await tx.select({ id: ticketApprovals.id, approverId: ticketApprovals.approverId, approverName: identities.name,
        status: ticketApprovals.status, comment: ticketApprovals.comment, decidedAt: ticketApprovals.decidedAt })
        .from(ticketApprovals).innerJoin(identities, eq(identities.id, ticketApprovals.approverId)).where(eq(ticketApprovals.ticketId, id));
      const [catalogItem] = t.catalogItemId
        ? await tx.select({ id: catalogItems.id, name: catalogItems.name, fields: catalogItems.fields }).from(catalogItems).where(eq(catalogItems.id, t.catalogItemId))
        : [];
      const linkedProblems = await tx.select({ id: problems.id, number: problems.number, title: problems.title, status: problems.status })
        .from(problemTickets).innerJoin(problems, eq(problems.id, problemTickets.problemId)).where(eq(problemTickets.ticketId, id));
      return { ...ticket, client: client ?? null, contact: contact ?? null, catalogItem: catalogItem ?? null, approvals, problems: linkedProblems, messages, timeEntries: time };
    });
  }

  update(ctx: TenantCtx, id: string, input: UpdateTicket) {
    return this.tx(ctx, (tx) => this.updateInTx(tx, ctx, id, input));
  }

  /** Mesma regra de update, dentro de uma transação já aberta (ex.: aprovar sugestão da IA). */
  async updateInTx(tx: Tx, ctx: TenantCtx, id: string, input: UpdateTicket, meta?: Record<string, unknown>) {
    {
      const [cur] = await tx.select().from(tickets).where(eq(tickets.id, id)).limit(1).for("update");
      if (!cur) throw notFound("ticket");
      if (cur.version !== input.version) throw new ConflictException({ code: "version_conflict", currentVersion: cur.version });
      const { version: _v, ...changes } = input;
      const patch: Record<string, unknown> = { ...changes };
      const now = new Date();

      if (changes.status && changes.status !== cur.status) {
        // Pausa e retomada do relógio de SLA.
        if (isPaused(changes.status) && !cur.slaPausedAt) patch.slaPausedAt = now;
        if (!isPaused(changes.status) && cur.slaPausedAt) {
          const pausedMin = Math.round((now.getTime() - cur.slaPausedAt.getTime()) / 60_000);
          patch.slaPausedAt = null;
          patch.slaPausedMinutes = cur.slaPausedMinutes + pausedMin;
          if (cur.resolutionDueAt && !cur.resolutionBreached) patch.resolutionDueAt = new Date(cur.resolutionDueAt.getTime() + pausedMin * 60_000);
        }
        if (changes.status === "resolved") patch.resolvedAt = now;
        if (changes.status === "closed") { patch.closedAt = now; patch.resolvedAt = cur.resolvedAt ?? now; }
        if (!isClosed(changes.status) && isClosed(cur.status)) { patch.resolvedAt = null; patch.closedAt = null; }
      }
      // requisição aguardando aprovação não pode ser concluída
      if (cur.approvalStatus === "pending" && changes.status && ["resolved", "closed"].includes(changes.status))
        throw new ConflictException({ code: "approval_pending" });
      if (changes.assigneeId && cur.status === "new" && !changes.status) patch.status = "open";
      if (changes.contactId) patch.clientOrgId = await this.contactOrg(tx, changes.contactId);
      // Mudou prioridade ou contrato com o chamado aberto: recalcula prazos a partir da abertura.
      if ((changes.priority && changes.priority !== cur.priority) || (changes.contractId !== undefined && changes.contractId !== cur.contractId)) {
        const sla = await this.resolveSla(tx, changes.contractId === undefined ? cur.contractId : changes.contractId, changes.priority ?? cur.priority);
        const due = computeDueDates(cur.createdAt, sla.target, sla.calendar);
        patch.slaPolicyId = sla.policyId;
        if (!cur.firstRespondedAt) patch.firstResponseDueAt = due.firstResponseDueAt;
        patch.resolutionDueAt = due.resolutionDueAt
          ? new Date(due.resolutionDueAt.getTime() + cur.slaPausedMinutes * 60_000)
          : null;
      }
      const [row] = await tx.update(tickets).set(patch).where(and(eq(tickets.id, id), eq(tickets.version, input.version))).returning();
      if (!row) throw new ConflictException({ code: "version_conflict" });
      await this.log(tx, ctx, "ticket.updated", id, {
        ...meta,
        changes: Object.fromEntries(Object.keys(changes).map((k) => [k, { from: (cur as Record<string, unknown>)[k], to: (changes as Record<string, unknown>)[k] }])),
      });
      const { search: _s, ...ticket } = row as typeof row & { search?: unknown };
      return ticket;
    }
  }

  addMessage(ctx: TenantCtx, ticketId: string, input: CreateMessage) {
    return this.tx(ctx, async (tx) => {
      const [t] = await tx.select({ id: tickets.id, firstRespondedAt: tickets.firstRespondedAt, status: tickets.status, version: tickets.version })
        .from(tickets).where(eq(tickets.id, ticketId)).limit(1);
      if (!t) throw notFound("ticket");
      const [msg] = await tx.insert(ticketMessages).values({
        tenantId: ctx.tenantId, ticketId, visibility: input.visibility, authorType: "user", authorId: ctx.identityId, body: input.body,
      }).returning();
      // Primeira resposta pública da equipe cumpre o SLA de primeira resposta.
      if (input.visibility === "public" && !t.firstRespondedAt) {
        await tx.update(tickets).set({ firstRespondedAt: msg!.createdAt, ...(t.status === "new" ? { status: "open" as const } : {}) }).where(eq(tickets.id, ticketId));
      }
      await this.log(tx, ctx, "ticket.message_added", ticketId, { messageId: msg!.id, visibility: input.visibility });
      return msg!;
    });
  }

  addTime(ctx: TenantCtx, ticketId: string, input: CreateTimeEntry) {
    return this.tx(ctx, async (tx) => {
      const [t] = await tx.select({ id: tickets.id, clientOrgId: tickets.clientOrgId, contractId: tickets.contractId })
        .from(tickets).where(eq(tickets.id, ticketId)).limit(1);
      if (!t) throw notFound("ticket");
      let billRate: string | null = null;
      if (t.contractId) {
        const [c] = await tx.select({ hourlyRate: contracts.hourlyRate }).from(contracts).where(eq(contracts.id, t.contractId)).limit(1);
        billRate = c?.hourlyRate ?? null;
      }
      // custo/hora vigente da pessoa fica gravado no apontamento (a margem histórica não muda se o custo mudar depois)
      const [mc] = await tx.select({ hourlyCost: memberCosts.hourlyCost }).from(memberCosts).where(eq(memberCosts.identityId, ctx.identityId)).limit(1);
      // Sem data: "hoje" no fuso da organização (não em UTC, que vira o dia às 21h em São Paulo).
      const workDate = input.workDate ?? String(((await tx.execute(
        sql`SELECT to_char(now() AT TIME ZONE timezone, 'YYYY-MM-DD') AS d FROM tenants WHERE id = ${ctx.tenantId}`,
      )) as unknown as { d: string }[])[0]?.d ?? new Date().toISOString().slice(0, 10));
      const [row] = await tx.insert(timeEntries).values({
        tenantId: ctx.tenantId, identityId: ctx.identityId, ticketId, clientOrgId: t.clientOrgId, contractId: t.contractId,
        workDate, minutes: input.minutes, billable: input.billable,
        description: input.description, billRate, costRate: mc?.hourlyCost ?? null,
      }).returning();
      await this.log(tx, ctx, "time_entry.created", ticketId, { timeEntryId: row!.id, minutes: input.minutes, contractId: t.contractId });
      return row!;
    });
  }

  /** Marca estouros de SLA vencidos. Chamado por job periódico (e pelo Flow no futuro). */
  markBreaches(ctx: TenantCtx, now = new Date()) {
    return this.tx(ctx, async (tx) => {
      const fr = await tx.update(tickets).set({ firstResponseBreached: true })
        .where(and(isNull(tickets.firstRespondedAt), lt(tickets.firstResponseDueAt, now), eq(tickets.firstResponseBreached, false), inArray(tickets.status, ["new", "open"])))
        .returning({ id: tickets.id });
      const rs = await tx.update(tickets).set({ resolutionBreached: true })
        .where(and(lt(tickets.resolutionDueAt, now), eq(tickets.resolutionBreached, false), inArray(tickets.status, ["new", "open"])))
        .returning({ id: tickets.id });
      return { firstResponse: fr.length, resolution: rs.length };
    });
  }
}
