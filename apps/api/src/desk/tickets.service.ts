import { randomUUID } from "node:crypto";
import { BadRequestException, ConflictException, ForbiddenException, Injectable } from "@nestjs/common";
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, ne, notInArray, or, sql, type SQL } from "drizzle-orm";
import {
  aiApprovals, aiJobs, aiRuns, tenants, businessCalendars, calendarHolidays, catalogItems, clientContacts, clientOrgs, contractPeriods, contracts, identities, memberCosts, problemTickets, problems,
  auditEvents, serviceCategories, slaPolicies, slaTargets, teams, ticketApprovals, ticketTypes, ticketAttachments, ticketMessages, ticketReads, tickets, timeEntries,
  withContext, type Db, type Tx,
} from "@axion/db";
import { AuditService } from "../audit/audit.service.js";
import { mapDbError, notFound } from "../common/errors.js";
import { has, matches, searchNumber } from "../common/search.js";
import { MANAGERS, withToken, type TenantCtx } from "../common/tenant.guard.js";
import { InjectDb } from "../db/db.module.js";
import { MentionService } from "../mail/mention.service.js";
import { queueNewTicket } from "../mail/queue.js";
import { RequesterNotices } from "../mail/requester-notices.js";
import { onTicketStatus } from "../surveys/surveys.js";
import { resolveModules } from "../platform/modules.js";
import { defaultTeam, resolveType, ticketCategoryPath } from "./classification.js";
import { AttachmentStore, imageType } from "./attachment-store.js";
import { addBusinessMinutes, businessMinutesBetween, computeDueDates, type Calendar, type WeekHours } from "./sla.js";
import type { CreateMessage, CreateTicket, CreateTimeEntry, ListTickets, UpdateTicket, UpdateTimeEntry } from "./tickets.schemas.js";

const CLOSED = ["resolved", "closed", "cancelled"] as const;
const PAUSED = ["pending_customer", "pending_vendor", "on_hold"] as const;
const isPaused = (s: string) => (PAUSED as readonly string[]).includes(s);
const isClosed = (s: string) => (CLOSED as readonly string[]).includes(s);
/** Resolvido, fechado ou cancelado: a conversa com o cliente está travada (ADR-053). */
export const isLocked = (s: string) => isClosed(s);

type TicketRow = typeof tickets.$inferSelect;

/** Quem fez a mudança, para a auditoria: pessoa, agente de IA ou sistema (fluxo). */
type Actor = "user" | "agent" | "system";

@Injectable()
export class TicketsService {
  constructor(@InjectDb() private readonly db: Db, private readonly audit: AuditService, private readonly files: AttachmentStore, private readonly mentions: MentionService, readonly requester: RequesterNotices) {}

  private tx<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>) {
    return withContext(this.db, { tenantId: ctx.tenantId, identityId: ctx.identityId }, fn).catch(mapDbError);
  }

  private log(tx: Tx, ctx: TenantCtx, action: string, targetId: string, metadata?: Record<string, unknown>, actor: Actor = "user") {
    return this.audit.record(tx, { tenantId: ctx.tenantId, actorType: actor, actorId: actor === "user" ? ctx.identityId : null, action, targetType: "ticket", targetId, metadata: actor === "user" ? withToken(ctx, metadata) : metadata, ip: ctx.ip });
  }

  /** Política: a do contrato, senão a do cliente, senão a padrão do tenant. Devolve meta da prioridade e calendário. */
  private async resolveSla(tx: Tx, contractId: string | null | undefined, clientOrgId: string | null | undefined, priority: string) {
    let policyId: string | null = null;
    if (contractId) {
      const [c] = await tx.select({ slaPolicyId: contracts.slaPolicyId }).from(contracts).where(eq(contracts.id, contractId)).limit(1);
      if (!c) throw new BadRequestException({ code: "invalid_reference", field: "contractId" });
      policyId = c.slaPolicyId;
    }
    if (!policyId && clientOrgId) {
      const [o] = await tx.select({ slaPolicyId: clientOrgs.slaPolicyId }).from(clientOrgs).where(eq(clientOrgs.id, clientOrgId)).limit(1);
      policyId = o?.slaPolicyId ?? null;
    }
    if (!policyId) {
      const [d] = await tx.select({ id: slaPolicies.id }).from(slaPolicies).where(eq(slaPolicies.isDefault, true)).limit(1);
      policyId = d?.id ?? null;
    }
    if (!policyId) return { policyId: null, target: null, calendar: null };
    const [policy] = await tx.select().from(slaPolicies).where(eq(slaPolicies.id, policyId)).limit(1);
    const [target] = await tx.select().from(slaTargets)
      .where(and(eq(slaTargets.slaPolicyId, policyId), eq(slaTargets.priority, priority as "medium"))).limit(1);
    return { policyId, target: target ?? null, calendar: await this.loadCalendar(tx, policy?.calendarId) };
  }

  async loadCalendar(tx: Tx, calendarId: string | null | undefined): Promise<Calendar | null> {
    if (!calendarId) return null;
    const [cal] = await tx.select().from(businessCalendars).where(eq(businessCalendars.id, calendarId)).limit(1);
    const hol = await tx.select({ day: calendarHolidays.day }).from(calendarHolidays).where(eq(calendarHolidays.calendarId, calendarId));
    return cal ? { timezone: cal.timezone, hours: cal.hours as WeekHours, holidays: hol.map((h) => String(h.day)) } : null;
  }

  /** Horário de atendimento da política de SLA do chamado (null = 24x7). */
  async calendarOf(tx: Tx, ticketId: string): Promise<Calendar | null> {
    const [t] = await tx.select({ calendarId: slaPolicies.calendarId }).from(tickets)
      .innerJoin(slaPolicies, eq(slaPolicies.id, tickets.slaPolicyId)).where(eq(tickets.id, ticketId)).limit(1);
    return this.loadCalendar(tx, t?.calendarId);
  }

  /** Horário de atendimento da política padrão, para prazo de etapa que não é de um chamado. */
  async defaultCalendar(tx: Tx): Promise<Calendar | null> {
    const [p] = await tx.select({ calendarId: slaPolicies.calendarId }).from(slaPolicies).where(eq(slaPolicies.isDefault, true)).limit(1);
    return this.loadCalendar(tx, p?.calendarId);
  }

  /**
   * O que muda no chamado junto com o status: relógio de SLA, resolução e fechamento. Toda troca de status passa por aqui.
   * O relógio para em aguardando, em espera, resolvido, fechado e cancelado; ao voltar, os prazos andam o tempo útil parado.
   */
  async statusPatch(tx: Tx, cur: TicketRow, status: TicketRow["status"], now = new Date()): Promise<Partial<TicketRow>> {
    if (status === cur.status) return {};
    const patch: Partial<TicketRow> = { status };
    const stoppedAt = cur.slaPausedAt ?? (isClosed(cur.status) ? cur.resolvedAt ?? cur.closedAt : null);
    if (stoppedAt && !(isClosed(cur.status) && isClosed(status))) {
      const calendar = await this.calendarOf(tx, cur.id);
      const minutes = Math.round(businessMinutesBetween(stoppedAt, now, calendar));
      const push = (due: Date | null) => (due && due > stoppedAt ? addBusinessMinutes(due, minutes, calendar) : due);
      patch.slaPausedMinutes = cur.slaPausedMinutes + minutes;
      if (!cur.resolutionBreached) patch.resolutionDueAt = push(cur.resolutionDueAt);
      if (!cur.firstRespondedAt && !cur.firstResponseBreached) patch.firstResponseDueAt = push(cur.firstResponseDueAt);
    }
    patch.slaPausedAt = isPaused(status) ? now : null;
    patch.resolvedAt = status === "resolved" || status === "closed" ? (isClosed(cur.status) ? cur.resolvedAt : null) ?? now : status === "cancelled" ? cur.resolvedAt : null;
    patch.closedAt = status === "closed" || status === "cancelled" ? now : null;
    return patch;
  }

  /** Contrato em vigor do cliente, quando só existe um. Com dois ou mais, quem escolhe é a equipe. */
  async soleContract(tx: Tx, clientOrgId: string | null | undefined): Promise<string | undefined> {
    if (!clientOrgId) return undefined;
    const today = sql`(now() AT TIME ZONE (SELECT timezone FROM tenants WHERE id = ${contracts.tenantId}))::date`;
    const rows = await tx.select({ id: contracts.id }).from(contracts).where(and(eq(contracts.clientOrgId, clientOrgId), eq(contracts.status, "active"),
      sql`${contracts.startsOn} <= ${today}`, sql`coalesce(${contracts.endsOn}, 'infinity') >= ${today}`)).limit(2);
    return rows.length === 1 ? rows[0]!.id : undefined;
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
    extra: { catalogItemId?: string; customFields?: Record<string, unknown>; approvalStatus?: "none" | "pending"; requesterIdentityId?: string; relatedTicketId?: string } = {},
    /** Aberto por um fluxo: sem pessoa autora; `metadata` diz qual na auditoria. */
    system?: { metadata: Record<string, unknown> }) {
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
    const kind = await resolveType(tx, input);
    const teamId = input.teamId ?? (input.categoryId ? await defaultTeam(tx, input.categoryId) : undefined);
    const sla = await this.resolveSla(tx, input.contractId, clientOrgId, input.priority);
    const now = new Date();
    const due = computeDueDates(now, sla.target, sla.calendar);
    const [row] = await tx.insert(tickets).values({
      ...input, ...extra, ...kind, teamId, clientOrgId, tenantId: ctx.tenantId, status: input.assigneeId ? "open" : "new",
      slaPolicyId: sla.policyId, firstResponseDueAt: due.firstResponseDueAt, resolutionDueAt: due.resolutionDueAt,
      createdByType: system ? "system" : "user", createdById: system ? null : ctx.identityId, createdAt: now,
    }).returning();
    await this.log(tx, ctx, "ticket.created", row!.id, { number: row!.number, priority: row!.priority, channel: row!.channel, ...system?.metadata }, system ? "system" : "user");
    if (!row!.categoryId) await this.enqueueTriage(tx, ctx, row!.id);
    // Aberto pela equipe (ou por um fluxo) em nome do cliente: ele fica sabendo. Aberto por ele mesmo, não há aviso.
    await this.requester.opened(tx, ctx.tenantId, row!, system ? null : ctx.identityId);
    await queueNewTicket(tx, ctx.tenantId, row!, system ? null : ctx.identityId);
    return row!;
  }

  /** Chamado sem categoria entra na fila da triagem automática, na mesma transação (o worker roda depois). */
  private async enqueueTriage(tx: Tx, ctx: TenantCtx, ticketId: string) {
    const [t] = await tx.select({ mode: tenants.aiTriageMode, modules: tenants.modules }).from(tenants).where(eq(tenants.id, ctx.tenantId)).limit(1);
    if (!t || t.mode === "off" || !resolveModules(t.modules).ai) return;
    await tx.insert(aiJobs).values({ tenantId: ctx.tenantId, kind: "ticket_triage", ticketId });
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
      const found = f.q && matches(f.q, (w) => or(
        inArray(tickets.clientOrgId, tx.select({ id: clientOrgs.id }).from(clientOrgs).where(has(clientOrgs.name, w))),
        inArray(tickets.contactId, tx.select({ id: clientContacts.id }).from(clientContacts).where(has(clientContacts.name, w)))));
      if (found) where.push(found);
      // Buscou um número: o chamado com esse número vem primeiro, e só na primeira página.
      const exact = f.q ? searchNumber(f.q) : null;
      if (exact !== null && f.before) where.push(ne(tickets.number, exact));
      // Sugestão da triagem esperando decisão: no máximo uma por chamado (análise nova expira a anterior).
      if (f.ai === "pending") where.push(isNotNull(aiApprovals.id));
      if (f.before) where.push(lt(tickets.createdAt, new Date(f.before)));
      const rows = await tx.select({
        id: tickets.id, number: tickets.number, subject: tickets.subject, status: tickets.status, priority: tickets.priority,
        type: tickets.type, channel: tickets.channel, clientOrgId: tickets.clientOrgId, assigneeId: tickets.assigneeId,
        contactId: tickets.contactId, clientName: clientOrgs.name, contactName: clientContacts.name,
        teamId: tickets.teamId, contractId: tickets.contractId, resolutionDueAt: tickets.resolutionDueAt,
        firstResponseDueAt: tickets.firstResponseDueAt, firstRespondedAt: tickets.firstRespondedAt,
        resolutionBreached: tickets.resolutionBreached, firstResponseBreached: tickets.firstResponseBreached,
        tags: tickets.tags, createdAt: tickets.createdAt, updatedAt: tickets.updatedAt, version: tickets.version,
        typeId: tickets.typeId, typeName: ticketTypes.name, categoryId: tickets.categoryId, categoryName: ticketCategoryPath,
        suggestionId: aiApprovals.id, suggestionPayload: aiApprovals.payload, suggestionOutput: aiRuns.output,
      }).from(tickets)
        .leftJoin(ticketTypes, eq(ticketTypes.id, tickets.typeId))
        .leftJoin(aiApprovals, and(eq(aiApprovals.targetType, "ticket"), eq(aiApprovals.targetId, tickets.id),
          eq(aiApprovals.action, "ticket.apply_triage"), eq(aiApprovals.status, "pending")))
        .leftJoin(aiRuns, eq(aiRuns.id, aiApprovals.runId))
        .leftJoin(clientOrgs, eq(clientOrgs.id, tickets.clientOrgId))
        .leftJoin(clientContacts, eq(clientContacts.id, tickets.contactId))
        .where(and(...where)).orderBy(...(exact === null ? [] : [desc(eq(tickets.number, exact))]), desc(tickets.createdAt)).limit(f.limit);
      const last = rows.at(-1);
      const items = rows.map(({ suggestionId, suggestionPayload, suggestionOutput, ...r }) => {
        const p = suggestionPayload as { priority: string; type: string; categoryId: string | null } | null;
        const o = suggestionOutput as { category?: string | null; confidence?: number } | null;
        return { ...r, suggestion: suggestionId && p
          ? { approvalId: suggestionId, priority: p.priority, type: p.type, category: p.categoryId ? o?.category ?? null : null, confidence: o?.confidence ?? 0 } : null };
      });
      return { items, nextBefore: rows.length === f.limit && last ? last.createdAt.toISOString() : null };
    });
  }

  get(ctx: TenantCtx, id: string) {
    return this.tx(ctx, async (tx) => {
      const [t] = await tx.select().from(tickets).where(eq(tickets.id, id)).limit(1);
      if (!t) throw notFound("ticket");
      // Nome do autor: pessoa da equipe (identities) ou pessoa do cliente (client_contacts).
      const messages = await tx.select({
        id: ticketMessages.id, visibility: ticketMessages.visibility, authorType: ticketMessages.authorType, authorId: ticketMessages.authorId,
        body: ticketMessages.body, bodyFormat: ticketMessages.bodyFormat, channel: ticketMessages.channel, createdAt: ticketMessages.createdAt,
        editedAt: ticketMessages.editedAt,
        authorName: sql<string | null>`coalesce(${identities.name}, ${clientContacts.name})`,
      }).from(ticketMessages)
        .leftJoin(identities, and(sql`${ticketMessages.authorType} in ('user', 'agent')`, eq(identities.id, ticketMessages.authorId)))
        .leftJoin(clientContacts, and(eq(ticketMessages.authorType, "contact"), eq(clientContacts.id, ticketMessages.authorId)))
        .where(eq(ticketMessages.ticketId, id)).orderBy(asc(ticketMessages.createdAt));
      const files = await tx.select({
        id: ticketAttachments.id, messageId: ticketAttachments.messageId, fileName: ticketAttachments.fileName,
        contentType: ticketAttachments.contentType, sizeBytes: ticketAttachments.sizeBytes, createdAt: ticketAttachments.createdAt,
      }).from(ticketAttachments).where(and(eq(ticketAttachments.ticketId, id), sql`${ticketAttachments.messageId} is not null`))
        .orderBy(asc(ticketAttachments.createdAt));
      // locked: dentro de um período de contrato já fechado (a trava do banco recusa editar/excluir).
      const time = await tx.select({
        id: timeEntries.id, identityId: timeEntries.identityId, workDate: timeEntries.workDate, minutes: timeEntries.minutes,
        billable: timeEntries.billable, description: timeEntries.description, createdAt: timeEntries.createdAt, updatedAt: timeEntries.updatedAt,
        invoicedAt: timeEntries.invoicedAt, messageId: timeEntries.messageId, authorName: identities.name,
        locked: sql<boolean>`exists (select 1 from ${contractPeriods} p where p.tenant_id = ${timeEntries.tenantId} and p.contract_id = ${timeEntries.contractId}
          and ${timeEntries.workDate} between p.period_start and p.period_end)`,
      }).from(timeEntries)
        .leftJoin(identities, eq(identities.id, timeEntries.identityId))
        .where(eq(timeEntries.ticketId, id)).orderBy(asc(timeEntries.createdAt));
      const [client] = t.clientOrgId ? await tx.select({ id: clientOrgs.id, name: clientOrgs.name, taxId: clientOrgs.taxId }).from(clientOrgs).where(eq(clientOrgs.id, t.clientOrgId)) : [];
      const [category] = t.categoryId ? await tx.select({ id: serviceCategories.id, name: ticketCategoryPath }).from(tickets)
        .innerJoin(serviceCategories, eq(serviceCategories.id, tickets.categoryId)).where(eq(tickets.id, id)) : [];
      const [kind] = t.typeId ? await tx.select({ name: ticketTypes.name }).from(ticketTypes).where(eq(ticketTypes.id, t.typeId)) : [];
      const [team] = t.teamId ? await tx.select({ id: teams.id, name: teams.name }).from(teams).where(eq(teams.id, t.teamId)) : [];
      const [contact] = t.contactId ? await tx.select({ id: clientContacts.id, name: clientContacts.name, email: clientContacts.email, phone: clientContacts.phone,
        jobTitle: clientContacts.jobTitle, isVip: clientContacts.isVip, clientOrgId: clientContacts.clientOrgId, identityId: clientContacts.identityId }).from(clientContacts).where(eq(clientContacts.id, t.contactId)) : [];
      const [contract] = t.contractId ? await tx.select({ id: contracts.id, code: contracts.code, name: contracts.name, type: contracts.type })
        .from(contracts).where(eq(contracts.id, t.contractId)) : [];
      // "Lida às": última vez que o solicitante abriu a conversa no portal.
      const requesterIds = [t.requesterIdentityId, contact?.identityId].filter((x): x is string => !!x);
      const [read] = requesterIds.length
        ? await tx.select({ at: sql<string | null>`max(${ticketReads.lastReadAt})` }).from(ticketReads)
          .where(and(eq(ticketReads.ticketId, id), inArray(ticketReads.identityId, requesterIds)))
        : [];
      const { search: _s, ...ticket } = t as typeof t & { search?: unknown };
      const approvals = await tx.select({ id: ticketApprovals.id, approverId: ticketApprovals.approverId, approverName: identities.name,
        status: ticketApprovals.status, comment: ticketApprovals.comment, decidedAt: ticketApprovals.decidedAt })
        .from(ticketApprovals).innerJoin(identities, eq(identities.id, ticketApprovals.approverId)).where(eq(ticketApprovals.ticketId, id));
      const [catalogItem] = t.catalogItemId
        ? await tx.select({ id: catalogItems.id, name: catalogItems.name, fields: catalogItems.fields }).from(catalogItems).where(eq(catalogItems.id, t.catalogItemId))
        : [];
      const linkedProblems = await tx.select({ id: problems.id, number: problems.number, title: problems.title, status: problems.status })
        .from(problemTickets).innerJoin(problems, eq(problems.id, problemTickets.problemId)).where(eq(problemTickets.ticketId, id));
      // Ligação entre chamados (ADR-053): de qual este é continuação e quais vieram depois dele.
      const ref = { id: tickets.id, number: tickets.number, subject: tickets.subject, status: tickets.status };
      const [related] = t.relatedTicketId ? await tx.select(ref).from(tickets).where(eq(tickets.id, t.relatedTicketId)) : [];
      const followUps = await tx.select(ref).from(tickets).where(eq(tickets.relatedTicketId, id)).orderBy(asc(tickets.createdAt));
      return {
        ...ticket, related: related ?? null, followUps, client: client ?? null, contact: contact ?? null, contract: contract ?? null, category: category ?? null, typeName: kind?.name ?? null, team: team ?? null,
        requesterReadAt: read?.at ? new Date(read.at).toISOString() : null, catalogItem: catalogItem ?? null, approvals, problems: linkedProblems,
        // Mensagem escrita pelo cliente no portal aparece como "contact" para a equipe.
        messages: messages.map((m) => ({
          ...m, authorType: m.authorId && (m.authorId === t.requesterIdentityId || m.authorId === contact?.identityId) ? "contact" : m.authorType,
          attachments: files.filter((f) => f.messageId === m.id),
        })),
        timeEntries: time,
      };
    });
  }

  /**
   * Para interagir, o chamado precisa ter responsável (ADR-032); não precisa ser quem está interagindo.
   * Vale para gente da equipe: fluxo, IA e aprovação não passam por aqui.
   */
  async requireOwner(tx: Tx, id: string) {
    const [t] = await tx.select({ assigneeId: tickets.assigneeId }).from(tickets).where(eq(tickets.id, id)).limit(1).for("update");
    if (!t) throw notFound("ticket");
    if (!t.assigneeId) throw new ConflictException({ code: "assignee_required" });
  }

  /** "Você se torna o responsável?": sim. Se duas pessoas aceitam juntas, fica com a primeira e a outra é avisada. */
  assume(ctx: TenantCtx, id: string) {
    return this.tx(ctx, async (tx) => {
      const [t] = await tx.select().from(tickets).where(eq(tickets.id, id)).limit(1).for("update");
      if (!t) throw notFound("ticket");
      if (t.assigneeId && t.assigneeId !== ctx.identityId) {
        const [who] = await tx.select({ name: identities.name }).from(identities).where(eq(identities.id, t.assigneeId)).limit(1);
        throw new ConflictException({ code: "already_assigned", assigneeId: t.assigneeId, assigneeName: who?.name ?? null });
      }
      if (!t.assigneeId) await this.updateInTx(tx, ctx, id, { version: t.version, assigneeId: ctx.identityId }, { assumed: true });
      return { id, assigneeId: ctx.identityId };
    });
  }

  update(ctx: TenantCtx, id: string, input: UpdateTicket) {
    return this.tx(ctx, async (tx) => {
      // Encaminhar (pessoa ou fila) é o que dá dono ao chamado: não exige um antes.
      const { version: _v, assigneeId, teamId: _t, ...rest } = input;
      if (!assigneeId && Object.keys(rest).length) await this.requireOwner(tx, id);
      return this.updateInTx(tx, ctx, id, input);
    });
  }

  /** Mesma regra de update, dentro de uma transação já aberta (ex.: aprovar sugestão da IA). */
  async updateInTx(tx: Tx, ctx: TenantCtx, id: string, input: UpdateTicket, meta?: Record<string, unknown>, actor: Actor = "user") {
    {
      const [cur] = await tx.select().from(tickets).where(eq(tickets.id, id)).limit(1).for("update");
      if (!cur) throw notFound("ticket");
      if (cur.version !== input.version) throw new ConflictException({ code: "version_conflict", currentVersion: cur.version });
      const { version: _v, ...asked } = input;
      const changes: Omit<UpdateTicket, "version" | "typeId"> & { typeId?: string | null } = asked;
      if (asked.typeId ? asked.typeId !== cur.typeId : asked.type && asked.type !== cur.type) {
        const kind = await resolveType(tx, { typeId: asked.typeId, type: asked.type ?? cur.type });
        changes.typeId = kind.typeId;
        if (kind.type !== cur.type) changes.type = kind.type; else delete changes.type;
      }
      const patch: Record<string, unknown> = { ...changes };
      const now = new Date();

      // requisição aguardando aprovação não pode ser concluída
      if (cur.approvalStatus === "pending" && changes.status && ["resolved", "closed"].includes(changes.status))
        throw new ConflictException({ code: "approval_pending" });
      // Assumir um chamado novo já o coloca em atendimento.
      const status = changes.status ?? (changes.assigneeId && cur.status === "new" ? "open" : cur.status);
      Object.assign(patch, await this.statusPatch(tx, cur, status, now));
      if (changes.contactId) patch.clientOrgId = await this.contactOrg(tx, changes.contactId);
      // Mudou prioridade, contrato ou empresa com o chamado aberto: recalcula prazos a partir da abertura.
      const clientOrgId = (patch.clientOrgId as string | undefined) ?? cur.clientOrgId;
      if ((changes.priority && changes.priority !== cur.priority) || (changes.contractId !== undefined && changes.contractId !== cur.contractId) || clientOrgId !== cur.clientOrgId) {
        const sla = await this.resolveSla(tx, changes.contractId === undefined ? cur.contractId : changes.contractId, clientOrgId, changes.priority ?? cur.priority);
        const paused = (patch.slaPausedMinutes as number | undefined) ?? cur.slaPausedMinutes;
        const due = computeDueDates(cur.createdAt, sla.target && {
          firstResponseMinutes: sla.target.firstResponseMinutes + paused, resolutionMinutes: sla.target.resolutionMinutes + paused,
        }, sla.calendar);
        patch.slaPolicyId = sla.policyId;
        if (!cur.firstRespondedAt) patch.firstResponseDueAt = due.firstResponseDueAt;
        patch.resolutionDueAt = due.resolutionDueAt;
      }
      const [row] = await tx.update(tickets).set(patch).where(and(eq(tickets.id, id), eq(tickets.version, input.version))).returning();
      if (!row) throw new ConflictException({ code: "version_conflict" });
      await this.log(tx, ctx, "ticket.updated", id, {
        ...meta,
        changes: {
          ...Object.fromEntries(Object.keys(changes).map((k) => [k, { from: (cur as Record<string, unknown>)[k], to: (changes as Record<string, unknown>)[k] }])),
          ...(status !== cur.status ? { status: { from: cur.status, to: status } } : {}),
        },
      }, actor);
      if (status !== cur.status) {
        await this.requester.status(tx, ctx.tenantId, row, actor === "system" ? null : ctx.identityId);
        await onTicketStatus(tx, ctx.tenantId, row);
      }
      const { search: _s, ...ticket } = row as typeof row & { search?: unknown };
      return ticket;
    }
  }

  addMessage(ctx: TenantCtx, ticketId: string, input: CreateMessage) {
    return this.tx(ctx, async (tx) => { await this.requireOwner(tx, ticketId); return this.addMessageInTx(tx, ctx, ticketId, input); });
  }

  async addMessageInTx(tx: Tx, ctx: TenantCtx, ticketId: string, input: CreateMessage, meta?: Record<string, unknown>) {
    {
      const [t] = await tx.select().from(tickets).where(eq(tickets.id, ticketId)).limit(1).for("update");
      if (!t) throw notFound("ticket");
      // Conversa encerrada para os dois lados: quem quer falar com o cliente reabre. Nota interna e horas continuam.
      if (input.visibility === "public" && isLocked(t.status)) throw new ConflictException({ code: "ticket_closed" });
      const [msg] = await tx.insert(ticketMessages).values({
        tenantId: ctx.tenantId, ticketId, visibility: input.visibility, authorType: "user", authorId: ctx.identityId, body: input.body,
      }).returning();
      // Primeira resposta pública da equipe cumpre o SLA de primeira resposta.
      const opens = input.visibility === "public" && t.status === "new";
      if (input.visibility === "public" && (!t.firstRespondedAt || opens)) {
        await tx.update(tickets).set({ firstRespondedAt: t.firstRespondedAt ?? msg!.createdAt, ...(opens ? await this.statusPatch(tx, t, "open") : {}) }).where(eq(tickets.id, ticketId));
      }
      const attached = await this.linkAttachments(tx, ctx, ticketId, msg!.id, input.attachmentIds);
      await this.log(tx, ctx, "ticket.message_added", ticketId, { ...meta, messageId: msg!.id, visibility: input.visibility, attachments: attached || undefined,
        changes: opens ? { status: { from: "new", to: "open" } } : undefined });
      // Mesmo envio: o texto vira a descrição do apontamento (tudo ou nada).
      const timeEntry = input.timeEntry
        ? await this.addTimeInTx(tx, ctx, ticketId, { ...input.timeEntry, description: input.body.slice(0, 2000) }, msg!.id)
        : null;
      const mentioned = await this.mentions.notify(tx, ctx, {
        ticketId, ticketNumber: t.number, subject: t.subject, messageId: msg!.id, body: input.body, internal: input.visibility === "internal", chosen: input.mentionIds,
      });
      if (input.visibility === "public") await this.requester.reply(tx, ctx.tenantId, t, input.body, msg!.id, ctx.identityId);
      return { ...msg!, timeEntry, mentioned };
    }
  }

  addTime(ctx: TenantCtx, ticketId: string, input: CreateTimeEntry) {
    return this.tx(ctx, async (tx) => { await this.requireOwner(tx, ticketId); return this.addTimeInTx(tx, ctx, ticketId, input); });
  }

  private async addTimeInTx(tx: Tx, ctx: TenantCtx, ticketId: string, input: CreateTimeEntry, messageId?: string) {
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
      description: input.description, billRate, costRate: mc?.hourlyCost ?? null, messageId,
    }).returning();
    await this.log(tx, ctx, "time_entry.created", ticketId, { timeEntryId: row!.id, minutes: input.minutes, billable: input.billable, contractId: t.contractId, messageId });
    return row!;
  }

  /**
   * Edição e exclusão de apontamentos: quem apontou, ou gestor (admin/manager).
   * Período de contrato fechado continua travado pelo banco (409 period_closed).
   */
  private async ownEntry(tx: Tx, ctx: TenantCtx, ticketId: string, entryId: string) {
    const [e] = await tx.select().from(timeEntries).where(and(eq(timeEntries.id, entryId), eq(timeEntries.ticketId, ticketId))).limit(1).for("update");
    if (!e) throw notFound("time_entry");
    if (e.identityId !== ctx.identityId && !MANAGERS.includes(ctx.role)) throw new ForbiddenException({ code: "forbidden_role" });
    if (e.invoicedAt) throw new ConflictException({ code: "period_closed" });
    return e;
  }

  updateTime(ctx: TenantCtx, ticketId: string, entryId: string, input: UpdateTimeEntry) {
    return this.tx(ctx, async (tx) => {
      await this.requireOwner(tx, ticketId);
      const cur = await this.ownEntry(tx, ctx, ticketId, entryId);
      const [row] = await tx.update(timeEntries).set(input).where(eq(timeEntries.id, entryId)).returning();
      await this.log(tx, ctx, "time_entry.updated", ticketId, {
        timeEntryId: entryId,
        changes: Object.fromEntries(Object.keys(input).map((k) => [k, { from: (cur as Record<string, unknown>)[k], to: (input as Record<string, unknown>)[k] }])),
      });
      return row!;
    });
  }

  deleteTime(ctx: TenantCtx, ticketId: string, entryId: string) {
    return this.tx(ctx, async (tx) => {
      await this.requireOwner(tx, ticketId);
      const cur = await this.ownEntry(tx, ctx, ticketId, entryId);
      await tx.delete(timeEntries).where(eq(timeEntries.id, entryId));
      await this.log(tx, ctx, "time_entry.deleted", ticketId, {
        timeEntryId: entryId, identityId: cur.identityId, minutes: cur.minutes, billable: cur.billable, workDate: cur.workDate, description: cur.description,
      });
    });
  }

  /** Trilha do chamado (auditoria append-only) com o nome de quem agiu. */
  history(ctx: TenantCtx, ticketId: string) {
    return this.tx(ctx, async (tx) => {
      const [t] = await tx.select({ id: tickets.id }).from(tickets).where(eq(tickets.id, ticketId)).limit(1);
      if (!t) throw notFound("ticket");
      return tx.select({
        id: auditEvents.id, action: auditEvents.action, actorType: auditEvents.actorType, actorName: identities.name,
        metadata: auditEvents.metadata, createdAt: auditEvents.createdAt,
      }).from(auditEvents).leftJoin(identities, eq(identities.id, auditEvents.actorId))
        .where(and(eq(auditEvents.tenantId, ctx.tenantId), eq(auditEvents.targetType, "ticket"), eq(auditEvents.targetId, ticketId)))
        .orderBy(desc(auditEvents.createdAt)).limit(200);
    });
  }

  /** Só anexos deste chamado, enviados pela própria pessoa e ainda sem mensagem. Devolve quantos foram ligados. */
  async linkAttachments(tx: Tx, ctx: TenantCtx, ticketId: string, messageId: string, attachmentIds: string[] = []) {
    const ids = [...new Set(attachmentIds)];
    if (!ids.length) return 0;
    const linked = await tx.update(ticketAttachments).set({ messageId })
      .where(and(inArray(ticketAttachments.id, ids), eq(ticketAttachments.ticketId, ticketId), isNull(ticketAttachments.messageId),
        eq(ticketAttachments.uploadedById, ctx.identityId)))
      .returning({ id: ticketAttachments.id });
    if (linked.length !== ids.length) throw new BadRequestException({ code: "invalid_reference", field: "attachmentIds" });
    return ids.length;
  }

  /** Anexo enviado antes da mensagem; vira parte dela ao enviar (attachmentIds). */
  upload(ctx: TenantCtx, ticketId: string, fileName: string, contentType: string, data: Buffer) {
    return this.tx(ctx, async (tx) => {
      await this.requireOwner(tx, ticketId);
      return this.uploadInTx(tx, ctx, ticketId, fileName, contentType, data);
    });
  }

  /** Quem chama já conferiu que a pessoa alcança o chamado. */
  async uploadInTx(tx: Tx, ctx: TenantCtx, ticketId: string, fileName: string, declaredType: string, data: Buffer, meta?: Record<string, unknown>) {
    if (!data.length) throw new BadRequestException({ code: "empty_file" });
    const id = randomUUID();
    const key = `${ctx.tenantId}/${ticketId}/${id}`;
    // "image/*" só quando os bytes confirmam: é o que a tela usa para decidir pela miniatura.
    const contentType = imageType(data) ?? (declaredType.startsWith("image/") ? "application/octet-stream" : declaredType);
    const sha256 = await this.files.put(key, data);
    try {
      const [row] = await tx.insert(ticketAttachments).values({
        id, tenantId: ctx.tenantId, ticketId, fileName, contentType, sizeBytes: data.length,
        storageKey: key, sha256, uploadedByType: "user", uploadedById: ctx.identityId,
      }).returning({ id: ticketAttachments.id, fileName: ticketAttachments.fileName, contentType: ticketAttachments.contentType, sizeBytes: ticketAttachments.sizeBytes });
      await this.log(tx, ctx, "ticket.attachment_uploaded", ticketId, { ...meta, attachmentId: id, fileName, sizeBytes: data.length });
      return row!;
    } catch (e) {
      await this.files.remove(key);
      throw e;
    }
  }

  download(ctx: TenantCtx, ticketId: string, attachmentId: string) {
    return this.tx(ctx, async (tx) => {
      const [a] = await tx.select().from(ticketAttachments)
        .where(and(eq(ticketAttachments.id, attachmentId), eq(ticketAttachments.ticketId, ticketId))).limit(1);
      if (!a) throw notFound("attachment");
      return this.readFile(a);
    });
  }

  async readFile(a: { fileName: string; storageKey: string }) {
    return { fileName: a.fileName, data: await this.files.get(a.storageKey) };
  }
}
