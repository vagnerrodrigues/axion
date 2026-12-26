import { Injectable } from "@nestjs/common";
import { z } from "zod";
import { BusinessService } from "../../business/business.service.js";
import { FinanceService } from "../../business/finance.js";
import { MANAGERS, type TenantCtx } from "../../common/tenant.guard.js";
import { PRIORITIES, STATUSES, TYPES } from "../../desk/tickets.schemas.js";
import { TicketsService } from "../../desk/tickets.service.js";
import { InsightsService } from "../../insights/insights.service.js";
import { KbService } from "../../kb/kb.js";
import { ChangesService } from "../../itsm/changes.js";
import { ProblemsService } from "../../itsm/problems.js";
import { OpsService } from "../../ops/ops.js";
import { TeamService } from "../../team/team.service.js";
import { parseStates, SEFAZ_DESCRIPTION } from "./sefaz.js";
import type { Proposal, Ref } from "./assistant.types.js";
import { AssistantQueries, hoursStatsSchema, ticketStatsSchema } from "./queries.js";
import { makeToolbox, tool, ToolError, type Tool, type Toolbox } from "./toolbox.js";

const LIST = 20;
export const cut = (s: string | null | undefined, n: number) => (s && s.length > n ? `${s.slice(0, n)}… [texto cortado]` : s ?? null);
export const list = <T, U>(rows: T[], map: (r: T) => U, max = LIST) => ({ items: rows.slice(0, max).map(map), has_more: rows.length > max });
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

/**
 * Tudo que o assistente alcança. Cada ferramenta chama o mesmo serviço da tela, com o contexto da pessoa:
 * RLS do tenant e regras de papel valem igual. Consultas leem; propose_* só registra proposta (ADR-010).
 */
@Injectable()
export class AssistantTools {
  constructor(
    private readonly tickets: TicketsService,
    private readonly business: BusinessService,
    private readonly finance: FinanceService,
    private readonly insights: InsightsService,
    private readonly problems: ProblemsService,
    private readonly changes: ChangesService,
    private readonly team: TeamService,
    private readonly ops: OpsService,
    private readonly queries: AssistantQueries,
    private readonly kb: KbService,
  ) {}

  /** Artigos que respondem à pergunta, com o mesmo alcance da ferramenta: é o que o servidor anexa antes do modelo. */
  knowledge(ctx: TenantCtx, q: string) {
    return this.kb.answers(ctx, q);
  }

  toolbox(ctx: TenantCtx): Toolbox {
    return makeToolbox((ref, propose) => this.tools(ctx, ref, propose));
  }

  private tools(ctx: TenantCtx, ref: (r: Ref) => void, propose: (p: Proposal) => void): Record<string, Tool> {
    const ticketRef = (t: { id: string; number: number; subject: string }) => ref({ kind: "ticket", id: t.id, key: `#${t.number}`, label: t.subject });
    const clientRef = (id: string | null | undefined, name: string | null | undefined) => { if (id && name) ref({ kind: "client", id, key: name, label: name }); };
    const findTicket = async (number: number) => {
      const { items } = await this.tickets.list(ctx, { q: `#${number}`, limit: 1 });
      if (!items[0]) throw new ToolError(`ticket #${number} not found`);
      return items[0];
    };
    const member = async (id: string) => {
      const m = (await this.team.people(ctx, [id]))[0];
      if (!m || m.role === "requester") throw new ToolError("assignee_id is not an active team member; use list_team");
      return m.name;
    };

    const common: Record<string, Tool> = {
      operations_overview: tool({
        description: "Retrato da operação agora: chamados abertos, meus, sem responsável, abertos e resolvidos hoje e no mês, SLA estourado e a vencer em 4 h, por prioridade, horas, satisfação, empresas com mais chamados e a lista do que pede atenção. Use para 'como está a operação', 'o que é urgente', 'resumo do dia'.",
        schema: z.object({}),
        run: async () => {
          const { series, history: _h, urgent: _u, topClients, attention, ...c } = await this.insights.cockpit(ctx);
          attention.forEach((t) => ticketRef(t as unknown as { id: string; number: number; subject: string }));
          topClients.forEach((x) => clientRef(x.id, x.name));
          return { ...c, last_14_days: series, top_clients: topClients.map(({ trend: _t, id: _i, ...x }) => x), needs_attention: attention };
        },
      }),
      search_tickets: tool({
        description: `Lista chamados, do mais novo para o mais antigo (até ${LIST}). A busca q procura todas as palavras no assunto e na descrição: use uma ou duas palavras-chave. Para contar, use ticket_stats.`,
        schema: z.object({
          q: z.string().trim().max(200).optional().describe("Palavras-chave ou número (#123)."),
          status: z.union([z.enum(STATUSES), z.literal("active")]).optional().describe("active = em aberto (não resolvido, fechado nem cancelado)."),
          priority: z.enum(PRIORITIES).optional(),
          assignee: z.union([z.literal("me"), z.literal("none"), z.uuid()]).optional().describe("me = da pessoa que pergunta; none = sem responsável; ou identity_id de list_team."),
          client_id: z.uuid().optional().describe("id vindo de search_clients."),
          contact_id: z.uuid().optional(),
        }),
        run: async (i) => {
          const { items } = await this.tickets.list(ctx, { q: i.q || undefined, status: i.status, priority: i.priority, assignee: i.assignee, clientId: i.client_id, contactId: i.contact_id, limit: LIST + 1 });
          items.slice(0, LIST).forEach((t) => { ticketRef(t); clientRef(t.clientOrgId, t.clientName); });
          return list(items, (t) => ({
            number: t.number, subject: t.subject, status: t.status, priority: t.priority, type: t.type, client: t.clientName, contact: t.contactName,
            assignee_id: t.assigneeId, created_at: t.createdAt, resolution_due_at: t.resolutionDueAt, sla_breached: t.resolutionBreached,
          }));
        },
      }),
      get_ticket: tool({
        description: "Abre um chamado: dados, solicitante, contrato, conversa (públicas e notas internas) e horas apontadas. Informe number, ou id quando a tela atual for /tickets/<id>.",
        schema: z.object({ number: z.number().int().positive().optional(), id: z.uuid().optional() }),
        run: async (i) => {
          if (!i.id && !i.number) throw new ToolError("number or id is required");
          const t = await this.tickets.get(ctx, i.id ?? (await findTicket(i.number!)).id);
          ticketRef(t); clientRef(t.client?.id, t.client?.name);
          if (t.contact) ref({ kind: "contact", id: t.contact.id, key: t.contact.name, label: t.contact.name });
          t.problems.forEach((p) => ref({ kind: "problem", id: p.id, key: `PRB-${p.number}`, label: p.title }));
          const assignee = t.assigneeId ? (await this.team.people(ctx, [t.assigneeId]))[0]?.name ?? null : null;
          return {
            number: t.number, subject: t.subject, description: cut(t.description, 4000), status: t.status, priority: t.priority, type: t.type,
            client: t.client?.name, contact: t.contact && { name: t.contact.name, email: t.contact.email, phone: t.contact.phone, vip: t.contact.isVip },
            contract: t.contract?.name, category: t.category?.name, team: t.team?.name, assignee, tags: t.tags,
            created_at: t.createdAt, first_responded_at: t.firstRespondedAt, resolution_due_at: t.resolutionDueAt, resolved_at: t.resolvedAt, sla_breached: t.resolutionBreached,
            problems: t.problems.map((p) => ({ number: `PRB-${p.number}`, title: p.title, status: p.status })),
            messages_total: t.messages.length,
            last_messages: t.messages.slice(-20).map((m) => ({ at: m.createdAt, by: m.authorName, author_type: m.authorType, visibility: m.visibility, body: cut(m.body, 1500), files: m.attachments.length ? m.attachments.map((a) => a.fileName) : undefined })),
            hours_logged: Math.round((t.timeEntries.reduce((s, e) => s + e.minutes, 0) / 60) * 100) / 100,
          };
        },
      }),
      ticket_stats: tool({
        description: "Conta chamados com filtros e agrupamento (empresa, responsável, status, prioridade, tipo, categoria, mês, dia). Traz total, em aberto, resolvidos, SLA estourado e tempo médio de resolução. É a fonte certa para 'quantos' e para ranking.",
        schema: ticketStatsSchema, run: (i) => this.queries.ticketStats(ctx, i),
      }),
      hours_stats: tool({
        description: "Soma horas apontadas num período, por empresa, pessoa, mês ou dia. Quem não é gestor recebe só as próprias horas (scope indica).",
        schema: hoursStatsSchema, run: (i) => this.queries.hoursStats(ctx, i),
      }),
      search_clients: tool({
        description: "Procura empresas clientes por nome, domínio ou CNPJ. Devolve o id usado nos filtros das outras ferramentas.",
        schema: z.object({ q: z.string().trim().max(100).optional() }),
        run: async (i) => list(await this.business.listClients(ctx, i.q || undefined), (c) => {
          clientRef(c.id, c.name);
          return { id: c.id, name: c.name, status: c.status, tier: c.tier, domain: c.domain };
        }),
      }),
      get_client: tool({
        description: "Ficha de uma empresa: pessoas e contratos.",
        schema: z.object({ client_id: z.uuid() }),
        run: async (i) => {
          const c = await this.business.getClient(ctx, i.client_id);
          clientRef(c.id, c.name);
          return {
            name: c.name, status: c.status, tier: c.tier, domain: c.domain, tax_id: c.taxId,
            contacts: list(c.contacts, (p) => ({ id: p.id, name: p.name, job_title: p.jobTitle, email: p.email, phone: p.phone, vip: p.isVip, open_tickets: p.openTickets })),
            contracts: list(c.contracts, (k) => ({ code: k.code, name: k.name, type: k.type, status: k.status, starts_on: k.startsOn, ends_on: k.endsOn, hours_included: k.hoursIncluded, billing_period: k.billingPeriod })),
          };
        },
      }),
      search_people: tool({
        description: "Procura pessoas das empresas clientes (solicitantes) por nome, e-mail, telefone ou empresa.",
        schema: z.object({ q: z.string().trim().min(1).max(100), client_id: z.uuid().optional() }),
        run: async (i) => list(await this.business.listContacts(ctx, { q: i.q, clientId: i.client_id, status: "active" }), (p) => {
          ref({ kind: "contact", id: p.id, key: p.name, label: p.name });
          return { id: p.id, name: p.name, client: p.clientName, client_id: p.clientOrgId, job_title: p.jobTitle, email: p.email, phone: p.phone, vip: p.isVip, open_tickets: p.openTickets };
        }),
      }),
      list_team: tool({
        description: "Pessoas ativas da equipe interna, com identity_id para usar como responsável.",
        schema: z.object({}),
        run: async () => list((await this.team.people(ctx)).filter((p) => p.role !== "requester"), (p) => ({ identity_id: p.identityId, name: p.name, role: p.role, is_me: p.identityId === ctx.identityId }), 100),
      }),
      list_problems: tool({
        description: "Problemas do ITSM (causa raiz de incidentes recorrentes, erros conhecidos).",
        schema: z.object({ q: z.string().trim().max(200).optional(), only_active: z.boolean().default(true) }),
        run: async (i) => list(await this.problems.list(ctx, { q: i.q || undefined, status: i.only_active ? "active" : undefined }), (p) => {
          ref({ kind: "problem", id: p.id, key: `PRB-${p.number}`, label: p.title });
          return { number: `PRB-${p.number}`, title: p.title, status: p.status, priority: p.priority, owner: p.ownerName, incidents: p.incidents, created_at: p.createdAt };
        }),
      }),
      list_changes: tool({
        description: "Mudanças planejadas (GMUD): risco, status e janela.",
        schema: z.object({ q: z.string().trim().max(200).optional(), only_active: z.boolean().default(true) }),
        run: async (i) => list(await this.changes.list(ctx, { q: i.q || undefined, status: i.only_active ? "active" : undefined }), (c) => {
          ref({ kind: "change", id: c.id, key: `CHG-${c.number}`, label: c.title });
          return { number: `CHG-${c.number}`, title: c.title, type: c.type, risk: c.risk, status: c.status, planned_start: c.plannedStart, planned_end: c.plannedEnd, owner: c.ownerName, client: c.clientName };
        }),
      }),
      search_knowledge: tool({
        description: "Procura artigos publicados na base de conhecimento, por sentido e por palavras. Descreva o problema numa frase, com programa, tela, código e texto do erro. similarity vai de 0 a 1 (null = achado só pelas palavras); confira se o artigo trata do mesmo problema antes de usar e cite o título. partial = artigo longo, vieram só os trechos mais próximos. visibility internal = só para a equipe, não copie para o cliente.",
        schema: z.object({ q: z.string().trim().min(3).max(300) }),
        run: async (i) => ({ articles: (await this.kb.answers(ctx, i.q)).map((a) => ({ title: a.title, body: a.body, partial: a.partial || undefined, similarity: a.similarity, visibility: a.visibility, updated_at: a.updatedAt })) }),
      }),
      sefaz_status: tool({
        description: `${SEFAZ_DESCRIPTION} Informe UFs (ex.: SP,MG) ou deixe vazio para todos.`,
        schema: z.object({ ufs: z.string().max(200).optional() }),
        run: async (i) => {
          const r = await this.ops.sefaz(ctx, parseStates(i.ufs));
          return {
            last_poll: r.lastPoll && { at: r.lastPoll.polledAt, ok: r.lastPoll.ok }, stale: r.stale,
            authorizers: r.authorizers.map((a) => ({
              code: a.code, kind: a.kind, ufs: a.ufs, overall: a.overall, uptime_24h_green: Math.round(a.uptime.h24.green * 1000) / 10,
              not_green: Object.entries(a.services).filter(([, s]) => s.status !== "green").map(([service, s]) => ({ service, status: s.status, since: s.since })),
            })),
            open_incidents: r.incidents.filter((x) => !x.endedAt).slice(0, LIST),
          };
        },
      }),
      propose_ticket: tool({
        description: "Propõe abrir um chamado. Nada é criado até a pessoa confirmar no cartão. Busque antes a empresa (search_clients) e a pessoa (search_people) para usar os ids.",
        schema: z.object({
          subject: z.string().trim().min(1).max(300),
          description: z.string().max(10_000).optional(),
          type: z.enum(TYPES).default("incident"),
          priority: z.enum(PRIORITIES).default("medium"),
          client_id: z.uuid().optional(),
          contact_id: z.uuid().optional(),
          assignee_id: z.uuid().optional().describe("identity_id vindo de list_team."),
        }),
        run: async (i) => {
          const contact = i.contact_id ? await this.business.getContact(ctx, i.contact_id) : null;
          if (contact && i.client_id && contact.clientOrgId !== i.client_id) throw new ToolError("contact belongs to another client");
          const clientId = contact?.clientOrgId ?? i.client_id;
          const client = contact?.clientName ?? (clientId ? (await this.business.getClient(ctx, clientId)).name : null);
          const assignee = i.assignee_id ? await member(i.assignee_id) : null;
          propose({
            action: "assistant.create_ticket",
            payload: {
              ticket: { subject: i.subject, description: i.description, type: i.type, priority: i.priority, clientOrgId: clientId, contactId: i.contact_id, assigneeId: i.assignee_id },
              names: { client, contact: contact?.name ?? null, assignee },
            },
          });
          return { proposed: true, waiting_for: "human_confirmation", ticket_number: "ainda não existe: só depois de confirmar; não cite número", client, contact: contact?.name ?? null, assignee };
        },
      }),
      propose_ticket_update: tool({
        description: "Propõe mudar status, prioridade, tipo ou responsável de um chamado. Nada muda até a pessoa confirmar no cartão.",
        schema: z.object({
          number: z.number().int().positive(),
          status: z.enum(STATUSES).optional(),
          priority: z.enum(PRIORITIES).optional(),
          type: z.enum(TYPES).optional(),
          assignee_id: z.uuid().nullable().optional().describe("identity_id de list_team; null tira o responsável."),
        }),
        run: async (i) => {
          const t = await findTicket(i.number);
          ticketRef(t);
          const diff = <T>(from: T, to: T | undefined) => (to === undefined || to === from ? undefined : { from, to });
          const changes = {
            status: diff(t.status, i.status), priority: diff(t.priority, i.priority), type: diff(t.type, i.type), assigneeId: diff(t.assigneeId, i.assignee_id),
          };
          if (!Object.values(changes).some(Boolean)) throw new ToolError("nothing to change: the ticket already has these values");
          const assigneeTo = changes.assigneeId?.to ? await member(changes.assigneeId.to) : null;
          const assigneeFrom = changes.assigneeId?.from ? (await this.team.people(ctx, [changes.assigneeId.from]))[0]?.name ?? null : null;
          propose({ action: "assistant.update_ticket", payload: { ticketId: t.id, number: t.number, subject: t.subject, changes, names: { assigneeFrom, assigneeTo } } });
          return { proposed: true, waiting_for: "human_confirmation", ticket: `#${t.number}`, changes };
        },
      }),
      propose_note: tool({
        description: "Propõe registrar uma nota interna (só a equipe vê) num chamado. Use para 'coloca uma nota', 'registra que...'. Para fechar ou resolver, use propose_ticket_update. Nada é gravado até a pessoa confirmar no cartão.",
        schema: z.object({ number: z.number().int().positive(), note: z.string().trim().min(1).max(5000) }),
        run: async (i) => {
          const t = await findTicket(i.number);
          ticketRef(t);
          if (!t.assigneeId) throw new ToolError("this ticket has no assignee; someone must take it before the team can write on it");
          propose({ action: "assistant.add_note", payload: { ticketId: t.id, number: t.number, subject: t.subject, note: i.note } });
          return { proposed: true, waiting_for: "human_confirmation", ticket: `#${t.number}` };
        },
      }),
    };
    if (!MANAGERS.includes(ctx.role)) return common;

    return {
      ...common,
      hour_banks: tool({
        description: "Banco de horas dos contratos ativos no período atual: incluídas, usadas, saldo e alerta (warning a partir de 80%, exceeded a partir de 100%).",
        schema: z.object({}),
        run: async () => list(await this.finance.hourBanks(ctx), (b) => ({
          contract: b.name, code: b.code, client: b.clientName, period: `${b.current.periodStart} a ${b.current.periodEnd}`, available_hours: b.available,
          used_hours: b.current.usedHours, balance: b.current.balance, usage_ratio: b.usageRatio, alert: b.alert, periods_to_close: b.pendingClose,
        }), 60),
      }),
      profitability: tool({
        description: "Receita, custo e margem por empresa num intervalo de meses (AAAA-MM). Só gestores.",
        schema: z.object({ from: month, to: month }),
        run: async (i) => {
          if (i.from > i.to) throw new ToolError("from must not be after to");
          const r = await this.finance.profitability(ctx, i.from, i.to);
          r.clients.forEach((c) => clientRef(c.clientId, c.clientName));
          // custo por pessoa é dado salarial: não sai para o modelo
          return { range: r.range, totals: r.totals, clients: list(r.clients, ({ clientId: _i, contracts: _c, ...c }) => c, 60) };
        },
      }),
    };
  }
}
