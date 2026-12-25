import { randomUUID } from "node:crypto";
import { HttpException, Injectable, Logger } from "@nestjs/common";
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import {
  BpmnValidationError, checkFlow, completeToken, FlowEngineError, formOf, mergeForm, messagesFor, ownerOf, parseBpmn, parseDuration, processFields, render, startInstance, TASK_ROLES, teamOf, triggerMatches, validateForm,
  type ActionConfig, type ActionType, type CallConfig, type Effect, type FormField, type InstanceState, type ProcessModel, type StepResult, type TaskConfig, type Variables,
} from "@axion/flow";
import {
  aiApprovals, clientContacts, clientOrgs, flowEvents, flowFiles, flowInstances, flowJobs, flowSteps, flows, flowVersions, identities, memberships, serviceCategories, teamMembers, teams,
  ticketMessages, tickets, withContext, type Db, type Tx,
} from "@axion/db";
import { AiService } from "../ai/ai.service.js";
import { AuditService } from "../audit/audit.service.js";
import type { Role, TenantCtx } from "../common/tenant.guard.js";
import { InjectDb } from "../db/db.module.js";
import { chain } from "../desk/classification.js";
import { addBusinessMinutes } from "../desk/sla.js";
import { AttachmentStore } from "../desk/attachment-store.js";
import { TicketsService } from "../desk/tickets.service.js";
import { tenantLimits } from "../platform/modules.js";
import { NotificationsService } from "./notifications.js";
import { RecordError, RecordStore } from "./records.js";
import { OutboundError } from "./safe-fetch.js";
import { WebhookService } from "./webhooks.js";

type Instance = typeof flowInstances.$inferSelect;
type Job = typeof flowJobs.$inferSelect;
type Flow = Pick<typeof flows.$inferSelect, "id" | "name">;

const MAX_ATTEMPTS = 5;
/** Fluxo que dispara fluxo: a partir daqui a cadeia para (dois fluxos que se respondem não rodam para sempre). */
const MAX_DEPTH = 5;
const NEEDS_TICKET = ["ticket.update", "ticket.assign", "ticket.comment", "ai.propose"];
/** Dono de uma tarefa: um só dos quatro. `external`: quem pediu, que não é da equipe. */
export interface Owner { assigneeId: string | null; assigneeRole: Role | null; assigneeTeamId: string | null; external: boolean }
/** Quem pediu, quando não é da equipe. */
export interface Requester { origin: "portal" | "link"; name: string; email: string; company?: string | null; trackHash?: string }
export const REQUESTER_OWNER: Owner = { assigneeId: null, assigneeRole: null, assigneeTeamId: null, external: true };
const owner = (o: Partial<Owner>): Owner => ({ assigneeId: null, assigneeRole: null, assigneeTeamId: null, external: false, ...o });
const LEADS: Role[] = ["admin", "manager"];

/** Falha de negócio: tentar de novo não resolve. */
const AI_DOWN_RETRY_MS = 2 * 60_000;
class ActionError extends Error { constructor(readonly code: string) { super(code); } }

function describe(e: unknown): { code: string; retryable: boolean } {
  if (e instanceof ActionError) return { code: e.code, retryable: false };
  if (e instanceof RecordError) return { code: e.code, retryable: false };
  if (e instanceof OutboundError) return { code: e.code, retryable: e.retryable };
  if (e instanceof FlowEngineError) return { code: `engine: ${e.message}`, retryable: false };
  if (e instanceof BpmnValidationError) return { code: "invalid_flow", retryable: false };
  if (e instanceof HttpException) return { code: (e.getResponse() as { code?: string }).code ?? e.message, retryable: e.getStatus() >= 500 && e.getStatus() !== 503 };
  return { code: e instanceof Error ? e.name : "error", retryable: true };
}

/** Faz as execuções andarem: inicia pelos eventos, executa ações, cumpre timers e aplica o resultado do motor. */
@Injectable()
export class FlowRuntime {
  private readonly logger = new Logger("Flow");
  /** Versão publicada não muda, então o modelo lido do XML pode ficar em memória. */
  private readonly models = new Map<string, ProcessModel>();

  constructor(
    @InjectDb() private readonly db: Db, private readonly audit: AuditService, private readonly tickets: TicketsService, private readonly ai: AiService,
    private readonly notices: NotificationsService, private readonly hooks: WebhookService, private readonly records: RecordStore, private readonly files: AttachmentStore,
  ) {}

  private sys<T>(tenantId: string, fn: (tx: Tx) => Promise<T>) { return withContext(this.db, { tenantId }, fn); }
  private systemCtx(tenantId: string): TenantCtx { return { tenantId, identityId: "", role: "technician", ip: null }; }

  async model(tx: Tx, versionId: string): Promise<ProcessModel> {
    const hit = this.models.get(versionId);
    if (hit) return hit;
    const [v] = await tx.select({ xml: flowVersions.xml }).from(flowVersions).where(eq(flowVersions.id, versionId)).limit(1);
    if (!v) throw new ActionError("version_missing");
    const model = parseBpmn(v.xml);
    checkFlow(model); // preenche os padrões da configuração
    if (this.models.size >= 200) this.models.delete(this.models.keys().next().value!);
    this.models.set(versionId, model);
    return model;
  }

  // ---------- Dados do chamado para condições e textos ----------
  async ticketVars(tx: Tx, ticketId: string): Promise<Record<string, unknown>> {
    const [t] = await tx.select({
      id: tickets.id, number: tickets.number, subject: tickets.subject, status: tickets.status, priority: tickets.priority, type: tickets.type, channel: tickets.channel,
      assigneeId: tickets.assigneeId, assigneeName: identities.name, teamId: tickets.teamId, teamName: teams.name, categoryId: tickets.categoryId, categoryName: serviceCategories.name,
      clientOrgId: tickets.clientOrgId, clientName: clientOrgs.name, contactName: clientContacts.name, contactVip: clientContacts.isVip, tags: tickets.tags,
      firstRespondedAt: tickets.firstRespondedAt, resolutionDueAt: tickets.resolutionDueAt, resolutionBreached: tickets.resolutionBreached,
      firstResponseBreached: tickets.firstResponseBreached, createdAt: tickets.createdAt,
    }).from(tickets).leftJoin(identities, eq(identities.id, tickets.assigneeId)).leftJoin(teams, eq(teams.id, tickets.teamId))
      .leftJoin(serviceCategories, eq(serviceCategories.id, tickets.categoryId)).leftJoin(clientOrgs, eq(clientOrgs.id, tickets.clientOrgId))
      .leftJoin(clientContacts, eq(clientContacts.id, tickets.contactId)).where(eq(tickets.id, ticketId)).limit(1);
    if (!t) throw new ActionError("ticket_missing");
    const up = t.categoryId ? chain(await tx.select({ id: serviceCategories.id, parentId: serviceCategories.parentId }).from(serviceCategories), t.categoryId).map((c) => c.id) : [];
    return JSON.parse(JSON.stringify({ ...t, categoryIds: up, categoryRootId: up.at(-1) ?? null })) as Record<string, unknown>; // datas em ISO: comparáveis nas condições
  }

  // ---------- Eventos ----------
  /** Um evento do Desk: acorda quem espera por ele e inicia os fluxos que combinam. */
  async processEvent(tenantId: string, eventId: string, attempts: number) {
    try {
      await this.sys(tenantId, async (tx) => {
        const [ev] = await tx.select().from(flowEvents).where(eq(flowEvents.id, eventId)).limit(1).for("update");
        if (!ev || ev.processedAt) return;
        const errors: string[] = [];
        if (!(await tenantLimits(tx, tenantId)).modules.flow) errors.push("module_disabled");
        else {
          const names = messagesFor(ev.type, ev.payload);
          if (names.length) await tx.update(flowJobs).set({ status: "queued", runAfter: new Date(), attempts: 0, output: { timedOut: false, message: ev.type, ...ev.payload } })
            .where(and(eq(flowJobs.ticketId, ev.ticketId), eq(flowJobs.kind, "message"), eq(flowJobs.status, "waiting"), inArray(flowJobs.messageName, names)));

          const found = await tx.select({ id: flows.id, name: flows.name, versionId: flows.activeVersionId, config: flows.triggerConfig }).from(flows)
            .where(and(eq(flows.status, "active"), eq(flows.triggerType, ev.type), ev.flowId ? eq(flows.id, ev.flowId) : undefined));
          if (found.length && ev.depth >= MAX_DEPTH) errors.push("chain_limit");
          else if (found.length) {
            const ticket = await this.ticketVars(tx, ev.ticketId);
            const event = { type: ev.type, ...ev.payload };
            for (const f of found) {
              if (f.id === ev.originFlowId) continue; // o próprio fluxo não se redispara com o que ele mudou
              // Cada fluxo no seu ponto de retorno: um desenho com defeito não impede os outros.
              await tx.transaction(async (sp) => {
                if (!triggerMatches(ev.type, f.config, { ticket, event })) return;
                await this.start(sp, tenantId, f, f.versionId!, { ticketId: ev.ticketId, triggerType: ev.type, eventId: ev.id, depth: ev.depth, vars: { ticket, event } });
              }).catch((e) => { errors.push(`${f.id}: ${describe(e).code}`); this.logger.warn(`fluxo ${f.id} não iniciou: ${(e as Error).message}`); });
            }
          }
        }
        await tx.update(flowEvents).set({ processedAt: new Date(), error: errors.join("; ").slice(0, 500) || null }).where(eq(flowEvents.id, eventId));
      });
    } catch (e) {
      this.logger.warn(`evento ${eventId}: ${(e as Error).message}`);
      await this.sys(tenantId, (tx) => tx.update(flowEvents).set({ error: describe(e).code.slice(0, 500),
        ...(attempts >= MAX_ATTEMPTS ? { processedAt: new Date() } : { runAfter: new Date(Date.now() + 30_000 * attempts) }) }).where(eq(flowEvents.id, eventId)));
    }
  }

  /** Inicia uma execução. Devolve null quando já há uma em andamento para o mesmo chamado. */
  async start(tx: Tx, tenantId: string, flow: Flow, versionId: string,
    o: { ticketId?: string; title?: string; triggerType: string; eventId?: string; depth?: number; startedBy?: string; recordId?: string; from?: Requester; /** Subprocesso: a etapa que o abriu e quem pediu o caso de origem. */ parent?: { jobId: string; name: string | null; email: string | null; company: string | null }; vars: Variables; ip?: string | null }): Promise<string | null> {
    const model = await this.model(tx, versionId);
    const r = startInstance(model, { ...o.vars, steps: {} });
    const [inst] = await tx.insert(flowInstances).values({
      tenantId, flowId: flow.id, versionId, ticketId: o.ticketId, recordId: o.recordId, title: o.title, eventId: o.eventId, triggerType: o.triggerType, startedBy: o.startedBy, depth: o.depth ?? 0, state: r.state,
      ...(o.from ? { origin: o.from.origin, requesterName: o.from.name, requesterEmail: o.from.email, requesterCompany: o.from.company, trackHash: o.from.trackHash } : {}),
      ...(o.parent ? { parentJobId: o.parent.jobId, requesterName: o.parent.name, requesterEmail: o.parent.email, requesterCompany: o.parent.company } : {}),
    }).onConflictDoNothing().returning();
    if (!inst) return null;
    if (inst.number) r.state.variables.case = { number: inst.number, title: inst.title };
    await this.audit.record(tx, { tenantId, actorType: o.startedBy ? "user" : "system", actorId: o.startedBy, action: "flow.started", targetType: o.ticketId ? "ticket" : "flow", targetId: o.ticketId ?? flow.id,
      metadata: { flowId: flow.id, flowName: flow.name, instanceId: inst.id, ...(inst.number ? { case: inst.number } : {}), trigger: o.triggerType, ...(o.from ? { origin: o.from.origin } : {}), ...(o.parent ? { parentJobId: o.parent.jobId } : {}) }, ip: o.ip });
    await this.apply(tx, inst, flow, model, r);
    return inst.id;
  }

  // ---------- Resultado do motor -> banco ----------
  private async apply(tx: Tx, inst: Instance, flow: Flow, model: ProcessModel, r: StepResult) {
    const { tenantId } = inst;
    if (r.state.history.length) await tx.insert(flowSteps).values(r.state.history.map((h) => {
      const n = model.nodes[h.nodeId]!;
      return { tenantId, instanceId: inst.id, nodeId: n.id, nodeName: n.name ?? null, nodeType: n.type, event: "entered" as const, ...(h.via ? { detail: { via: h.via } } : {}) };
    }));
    // O histórico mora em flow_steps; no estado só o que o motor precisa para continuar.
    const state: InstanceState = { ...r.state, history: [] };
    const done = r.state.status === "completed";
    await tx.update(flowInstances).set({ state, ...(done ? { status: "completed" as const, finishedAt: new Date() } : {}) }).where(eq(flowInstances.id, inst.id));
    for (const e of r.effects) if (e.kind !== "completed") await this.createJob(tx, inst, flow, model, e, state.variables);
    // Terminou um subprocesso: a etapa que esperava por ele volta para a fila com o resultado.
    if (done && inst.parentJobId) {
      const end = r.state.history.map((h) => model.nodes[h.nodeId]!).findLast((n) => n.type === "endEvent");
      await tx.update(flowJobs).set({ status: "queued", runAfter: new Date(), attempts: 0, output: { outcome: end?.id ?? "done", label: end?.name ?? null, instanceId: inst.id, number: inst.number, title: inst.title } })
        .where(and(eq(flowJobs.id, inst.parentJobId), eq(flowJobs.kind, "call"), eq(flowJobs.status, "waiting")));
    }
  }

  private async createJob(tx: Tx, inst: Instance, flow: Flow, model: ProcessModel, e: Exclude<Effect, { kind: "completed" }>, vars: Variables) {
    const node = model.nodes[e.nodeId]!;
    const base = { tenantId: inst.tenantId, instanceId: inst.id, ticketId: inst.ticketId, tokenId: e.tokenId, nodeId: e.nodeId, nodeName: node.name ?? null };
    if (e.kind === "serviceTask") await tx.insert(flowJobs).values({ ...base, kind: "action", taskType: e.taskType, status: "queued", runAfter: new Date() });
    else if (e.kind === "call") await tx.insert(flowJobs).values({ ...base, kind: "call", status: "queued", runAfter: new Date() });
    else if (e.kind === "timer") await tx.insert(flowJobs).values({ ...base, kind: "timer", status: "queued", runAfter: new Date(e.dueAt) });
    else if (e.kind === "awaitMessage") await tx.insert(flowJobs).values({ ...base, kind: "message", status: "waiting", messageName: e.messageName, runAfter: e.timeoutAt ? new Date(e.timeoutAt) : null });
    else {
      const c = node.config as unknown as TaskConfig;
      const ticket = vars.ticket as { assigneeId: string | null; number: number } | undefined; // fluxo de webhook pode ainda não ter chamado
      const spec = ownerOf(model, node)!;
      // Chamado sem responsável, pessoa que saiu ou equipe vazia: a tarefa vai para a coordenação em vez de ficar sem dono.
      let to = spec === "starter" && inst.origin !== "team" ? REQUESTER_OWNER : (await this.resolveOwner(tx, inst.tenantId, spec === "ticket_assignee" ? ticket?.assigneeId : spec === "starter" ? inst.startedBy : spec)) ?? owner({ assigneeRole: "coordinator" });
      if (c.notStarter && to.assigneeId && to.assigneeId === inst.startedBy) to = owner({ assigneeRole: "manager" });
      const dueAt = c.dueIn ? await this.stepDue(tx, inst.ticketId, parseDuration(c.dueIn), c.businessHours) : null;
      const [job] = await tx.insert(flowJobs).values({ ...base, kind: "task", status: "waiting", ...to, dueAt,
        instructions: c.instructions ? render(c.instructions, vars) : null, outcomes: c.outcomes?.length ? c.outcomes : null }).returning({ id: flowJobs.id });
      // Quem é de fora vê a tarefa no portal ou no endereço de acompanhamento.
      if (!to.external) await this.tellOwner(tx, inst.tenantId, to, { kind: "flow.task", title: node.name ?? flow.name, body: inst.title, link: this.taskLink(inst, job!.id),
        data: { caseNumber: inst.number ?? undefined, flowName: flow.name, ticketNumber: ticket?.number, jobId: job!.id, dueAt } });
    }
  }

  /** Papel, "team:<id>" ou pessoa. null = não há ninguém ativo para receber. */
  async resolveOwner(tx: Tx, tenantId: string, spec: string | null | undefined): Promise<Owner | null> {
    if (!spec) return null;
    if ((TASK_ROLES as readonly string[]).includes(spec)) return owner({ assigneeRole: spec as Role });
    const team = teamOf(spec);
    if (team) return (await this.teamPeople(tx, team)).length ? owner({ assigneeTeamId: team }) : null;
    const [m] = await tx.select({ id: memberships.identityId }).from(memberships)
      .where(and(eq(memberships.tenantId, tenantId), eq(memberships.identityId, spec), isNull(memberships.deactivatedAt), ne(memberships.role, "requester"))).limit(1);
    return m ? owner({ assigneeId: m.id }) : null;
  }

  private async teamPeople(tx: Tx, teamId: string) {
    return (await tx.select({ id: teamMembers.identityId }).from(teamMembers).innerJoin(memberships, and(eq(memberships.tenantId, teamMembers.tenantId), eq(memberships.identityId, teamMembers.identityId)))
      .where(and(eq(teamMembers.teamId, teamId), isNull(memberships.deactivatedAt), ne(memberships.role, "requester")))).map((m) => m.id);
  }

  /** Caso de processo abre a tarefa com o formulário; automação de chamado abre o chamado. */
  taskLink(inst: Instance, jobId: string) { return inst.ticketId && !inst.number ? `/tickets/${inst.ticketId}` : `/flows/tasks/${jobId}`; }

  /** SLA da etapa. Em horário de atendimento, usa o calendário da política do chamado ou, sem chamado, o da política padrão. */
  private async stepDue(tx: Tx, ticketId: string | null, ms: number, business: boolean) {
    const now = new Date();
    if (!business) return new Date(now.getTime() + ms);
    try { return addBusinessMinutes(now, Math.round(ms / 60_000), ticketId ? await this.tickets.calendarOf(tx, ticketId) : await this.tickets.defaultCalendar(tx)); }
    catch { return new Date(now.getTime() + ms); } // calendário sem nenhum horário cadastrado
  }

  async tellOwner(tx: Tx, tenantId: string, o: Pick<Owner, "assigneeId" | "assigneeRole"> & { assigneeTeamId?: string | null }, n: Parameters<NotificationsService["send"]>[3], alsoLeads = false) {
    const roles: Role[] = [...(o.assigneeRole ? [o.assigneeRole] : []), ...(alsoLeads ? LEADS : [])];
    const sent = await this.notices.send(tx, tenantId, { identityIds: [o.assigneeId, ...(o.assigneeTeamId ? await this.teamPeople(tx, o.assigneeTeamId) : [])], roles }, n);
    if (!sent) await this.notices.send(tx, tenantId, { roles: LEADS }, n); // papel sem ninguém: a gestão fica sabendo
  }

  /** Conclui um ponto de espera e avança. Chamar com a execução já travada (lock) nesta transação. */
  async complete(tx: Tx, inst: Instance, flow: Flow, job: Job, output: Record<string, unknown>, by?: string, form?: { data: Variables; raw: Record<string, unknown> }) {
    const model = await this.model(tx, inst.versionId);
    const state = inst.state as InstanceState;
    const steps = { ...(state.variables.steps as Record<string, unknown> | undefined), [job.nodeId]: output };
    const vars: Variables = { steps, ...(inst.ticketId ? { ticket: await this.ticketVars(tx, inst.ticketId) } : {}), ...form?.data };
    const r = completeToken(model, state, job.tokenId, vars);
    await tx.update(flowJobs).set({ status: "done", output, error: null, runAfter: null, finishedAt: new Date(), completedBy: by ?? null }).where(eq(flowJobs.id, job.id));
    await tx.insert(flowSteps).values({ tenantId: inst.tenantId, instanceId: inst.id, nodeId: job.nodeId, nodeName: job.nodeName, nodeType: model.nodes[job.nodeId]!.type, event: "completed", detail: form ? { ...output, data: form.raw } : output, actorId: by ?? null });
    await this.apply(tx, inst, flow, model, r);
  }

  /** Trava a execução e o trabalho. null = não há mais o que fazer (cancelada, concluída por outro). */
  async lock(tx: Tx, jobId: string, statuses: Job["status"][]) {
    const [ref] = await tx.select({ instanceId: flowJobs.instanceId }).from(flowJobs).where(eq(flowJobs.id, jobId)).limit(1);
    if (!ref) return null;
    const [inst] = await tx.select().from(flowInstances).where(eq(flowInstances.id, ref.instanceId)).limit(1).for("update");
    const [job] = await tx.select().from(flowJobs).where(eq(flowJobs.id, jobId)).limit(1).for("update");
    if (!inst || !job || inst.status !== "running" || !statuses.includes(job.status)) return null;
    const [flow] = await tx.select({ id: flows.id, name: flows.name }).from(flows).where(eq(flows.id, inst.flowId)).limit(1);
    return { inst, job, flow: flow! };
  }

  // ---------- Fila ----------
  async processJob(tenantId: string, jobId: string, attempts: number) {
    try {
      if (attempts > MAX_ATTEMPTS) throw new ActionError("max_attempts"); // a reserva venceu na última tentativa
      const external = await this.sys(tenantId, async (tx) => {
        const l = await this.lock(tx, jobId, ["running"]);
        if (!l) return null;
        if (!(await tenantLimits(tx, tenantId)).modules.flow) { // módulo desligado: a execução fica parada, não falha
          await tx.update(flowJobs).set({ status: "queued", attempts: 0, runAfter: new Date(Date.now() + 15 * 60_000) }).where(eq(flowJobs.id, jobId));
          return null;
        }
        const { inst, job, flow } = l;
        if (job.kind === "timer") { await this.complete(tx, inst, flow, job, {}); return null; }
        if (job.kind === "message") { await this.complete(tx, inst, flow, job, job.output ?? { timedOut: true }); return null; }
        if (job.kind === "approval") { await this.complete(tx, inst, flow, job, job.output ?? { decision: "expired" }, (job.output?.by as string | null) ?? undefined); return null; }
        if (job.kind === "call") { await this.call(tx, inst, flow, job); return null; }
        const node = (await this.model(tx, inst.versionId)).nodes[job.nodeId]!;
        const vars = { ...(inst.state as InstanceState).variables, ...(inst.ticketId ? { ticket: await this.ticketVars(tx, inst.ticketId) } : {}) } as Variables;
        if (!inst.ticketId && NEEDS_TICKET.includes(job.taskType!)) throw new ActionError("ticket_required");
        // Chamada para fora do banco não segura transação nem trava.
        if (job.taskType === "webhook") return { type: "webhook" as const, l, vars, target: await this.hooks.target(tx, (node.config as ActionConfig<"webhook">).endpointId) };
        if (job.taskType === "ai.propose") return { type: "ai" as const, l, vars, config: node.config as ActionConfig<"ai.propose"> };
        // Quem mudar daqui em diante é este fluxo: a origem vai junto com os eventos que nascerem.
        await tx.execute(sql`SELECT set_config('app.flow_id', ${flow.id}, true), set_config('app.flow_depth', ${String(inst.depth + 1)}, true)`);
        const output = await this.act(tx, inst, flow, job, node.config ?? {}, vars);
        await tx.execute(sql`SELECT set_config('app.flow_id', '', true), set_config('app.flow_depth', '', true)`);
        await this.complete(tx, inst, flow, job, output);
        return null;
      });
      if (!external) return;
      if (external.type === "webhook") {
        const { l, vars, target } = external;
        const res = await this.hooks.deliver(target, l.job.id, {
          id: l.job.id, type: "flow.action", sentAt: new Date().toISOString(), flow: l.flow, instanceId: l.inst.id, step: { id: l.job.nodeId, name: l.job.nodeName }, ticket: vars.ticket ?? null, steps: vars.steps ?? {},
          ...(l.inst.number ? { case: vars.case, data: vars.data ?? {}, totals: vars.totals ?? {} } : {}) });
        await this.finish(tenantId, jobId, { endpoint: target.name, ...res });
      } else await this.askAi(tenantId, external.l, external.config, external.vars);
    } catch (e) {
      const err = describe(e);
      // Modelo próprio fora do ar (ADR-015): a etapa espera, sem gastar tentativa nem derrubar o fluxo.
      if (err.code === "ai_unavailable") return this.postpone(tenantId, jobId, AI_DOWN_RETRY_MS);
      await this.fail(tenantId, jobId, attempts, err);
    }
  }

  private postpone(tenantId: string, jobId: string, ms: number) {
    return this.sys(tenantId, async (tx) => {
      if (await this.lock(tx, jobId, ["running"])) await tx.update(flowJobs).set({ status: "queued", attempts: 0, runAfter: new Date(Date.now() + ms) }).where(eq(flowJobs.id, jobId));
    });
  }

  // ---------- Subprocesso ----------
  /** Primeira passagem: abre o caso do outro processo e espera. Segunda, com o resultado: traz os campos e segue. */
  private async call(tx: Tx, inst: Instance, flow: Flow, job: Job) {
    const { tenantId } = inst;
    const c = (await this.model(tx, inst.versionId)).nodes[job.nodeId]!.config as unknown as CallConfig;
    const vars = (inst.state as InstanceState).variables;
    if (job.output?.cancelled) throw new ActionError("subprocess_cancelled");
    if (job.output) {
      const [child] = await tx.select({ state: flowInstances.state }).from(flowInstances).where(eq(flowInstances.id, job.output.instanceId as string)).limit(1);
      const theirs = ((child?.state as InstanceState | undefined)?.variables.data ?? {}) as Record<string, unknown>;
      const back = (c.form ?? []).filter((f) => Object.hasOwn(theirs, f.key)); // etapa por onde o caso não passou não traz nada
      const data = await this.carry(tx, tenantId, back.map((f) => [f, theirs[f.key]]), inst.id);
      return this.complete(tx, inst, flow, job, job.output, undefined, back.length ? { raw: data, data: mergeForm(vars, back, data) } : undefined);
    }
    if (inst.depth + 1 >= MAX_DEPTH) throw new ActionError("chain_limit"); // processo que chama a si mesmo, direto ou por outro
    const [f] = await tx.select().from(flows).where(eq(flows.id, c.flowId)).limit(1);
    if (!f || f.status !== "active" || f.kind !== "process" || f.formId) throw new ActionError("subprocess_unavailable");
    const model = await this.model(tx, f.activeVersionId!);
    const start = model.nodes[model.startId]!;
    const form = formOf(start);
    const mine = (vars.data ?? {}) as Record<string, unknown>;
    const given = form.flatMap((x): [FormField, unknown][] => { const from = c.map[x.key]; return x.type !== "info" && from && Object.hasOwn(mine, from) ? [[x, mine[from]]] : []; });
    // O formulário dele pode ter mudado depois que este desenho foi publicado.
    if (validateForm(form, Object.fromEntries(given.map(([x, v]) => [x.key, v]))).errors.length) throw new ActionError("subprocess_data");
    const id = await this.startChild(tx, inst, job, f, start.config, form, given);
    await this.audit.record(tx, { tenantId, actorType: "system", action: "flow.subprocess_started", targetType: "flow", targetId: f.id, metadata: { flowId: flow.id, flowName: flow.name, instanceId: inst.id, nodeId: job.nodeId, childId: id } });
  }

  private async startChild(tx: Tx, inst: Instance, job: Job, f: Flow & { activeVersionId: string | null }, start: Record<string, unknown> | undefined, form: FormField[], given: [FormField, unknown][]) {
    const vars = (inst.state as InstanceState).variables;
    const empty = Object.fromEntries(form.filter((x) => x.type !== "info").map((x) => [x.key, x.type === "boolean" ? false : ["multiselect", "file", "table"].includes(x.type) ? [] : null]));
    const data = await this.carry(tx, inst.tenantId, given, null);
    const first: Variables = { event: { type: "form.submitted", origin: "team" }, starter: vars.starter, parent: vars.case, ...mergeForm({}, form, { ...empty, ...data }) };
    const title = render(String(start?.title ?? ""), first).trim().slice(0, 300) || inst.title || f.name;
    // Espera antes de iniciar: um processo sem nenhuma espera termina dentro do próprio início.
    await tx.update(flowJobs).set({ status: "waiting", runAfter: null }).where(eq(flowJobs.id, job.id));
    // Cliente não é da equipe: o subprocesso guarda o nome dele, mas não é um pedido dele.
    const id = (await this.start(tx, inst.tenantId, f, f.activeVersionId!, { title, triggerType: "form.submitted", depth: inst.depth + 1, startedBy: inst.origin === "team" ? inst.startedBy ?? undefined : undefined,
      parent: { jobId: job.id, name: inst.requesterName, email: inst.requesterEmail, company: inst.requesterCompany }, vars: first }))!;
    const files = given.flatMap(([x]) => (x.type === "file" ? (data[x.key] as { id: string }[]).map((y) => y.id) : []));
    if (files.length) await tx.update(flowFiles).set({ instanceId: id }).where(inArray(flowFiles.id, files));
    return id;
  }

  /** Valores que passam de um caso para outro. Arquivo vai como cópia: cada caso controla quem vê o seu. */
  private async carry(tx: Tx, tenantId: string, values: [FormField, unknown][], instanceId: string | null) {
    const out: Record<string, unknown> = {};
    for (const [f, v] of values) {
      if (f.type !== "file") { out[f.key] = v; continue; }
      const ids = ((v ?? []) as { id: string }[]).map((x) => x.id);
      const rows = ids.length ? await tx.select().from(flowFiles).where(inArray(flowFiles.id, ids)) : [];
      const copies: { id: string; name: string; size: number }[] = [];
      for (const x of rows) {
        const id = randomUUID();
        const storageKey = `${tenantId}/flow/${id}`;
        await this.files.put(storageKey, await this.files.get(x.storageKey));
        await tx.insert(flowFiles).values({ id, tenantId, instanceId, fileName: x.fileName, contentType: x.contentType, sizeBytes: x.sizeBytes, storageKey, sha256: x.sha256, uploadedBy: x.uploadedBy });
        copies.push({ id, name: x.fileName, size: x.sizeBytes });
      }
      out[f.key] = copies;
    }
    return out;
  }

  private finish(tenantId: string, jobId: string, output: Record<string, unknown>) {
    return this.sys(tenantId, async (tx) => {
      const l = await this.lock(tx, jobId, ["running"]);
      if (l) await this.complete(tx, l.inst, l.flow, l.job, output);
    });
  }

  private async askAi(tenantId: string, l: { inst: Instance; job: Job; flow: Flow }, c: ActionConfig<"ai.propose">, vars: Variables) {
    const { inst, job, flow } = l;
    const r = await this.ai.proposeForFlow(tenantId, inst.ticketId!, {
      instruction: render(c.instruction, vars), allow: c.allow, flowId: flow.id, flowName: flow.name, instanceId: inst.id, nodeId: job.nodeId,
    }, async (tx, p) => {
      const now = await this.lock(tx, job.id, ["running"]);
      if (!now) { // cancelada enquanto a IA pensava: a proposta não fica pendurada para ninguém decidir
        if (p.approvalId) await tx.update(aiApprovals).set({ status: "expired", decidedAt: new Date() }).where(eq(aiApprovals.id, p.approvalId));
        return;
      }
      if (!p.approvalId) return this.complete(tx, now.inst, now.flow, now.job, { decision: "no_change", runId: p.runId });
      await tx.update(flowJobs).set({ kind: "approval", status: "waiting", runAfter: null, approvalId: p.approvalId }).where(eq(flowJobs.id, job.id));
      const t = vars.ticket as { assigneeId: string | null; number: number };
      await this.tellOwner(tx, tenantId, { assigneeId: t.assigneeId, assigneeRole: t.assigneeId ? null : "coordinator" }, {
        kind: "flow.approval", title: job.nodeName ?? flow.name, body: p.summary, link: `/tickets/${inst.ticketId}`, data: { flowName: flow.name, ticketNumber: t.number, approvalId: p.approvalId } });
    });
    if (r.status === "refused") throw new ActionError("ai_refused");
    if (r.status !== "succeeded") throw new OutboundError(`ai_${r.error ?? "failed"}`, true);
  }

  private async fail(tenantId: string, jobId: string, attempts: number, err: { code: string; retryable: boolean }) {
    this.logger.warn(`etapa ${jobId} (${attempts}): ${err.code}`);
    await this.sys(tenantId, async (tx) => {
      const l = await this.lock(tx, jobId, ["running"]);
      if (!l) return;
      const error = err.code.slice(0, 500);
      if (err.retryable && attempts < MAX_ATTEMPTS) {
        await tx.update(flowJobs).set({ status: "queued", error, runAfter: new Date(Date.now() + 30_000 * 4 ** (attempts - 1)) }).where(eq(flowJobs.id, jobId));
        return;
      }
      const { inst, job, flow } = l;
      await tx.update(flowJobs).set({ status: "failed", error, runAfter: null }).where(eq(flowJobs.id, jobId));
      await tx.update(flowInstances).set({ status: "failed", error }).where(eq(flowInstances.id, inst.id));
      await tx.insert(flowSteps).values({ tenantId, instanceId: inst.id, nodeId: job.nodeId, nodeName: job.nodeName, nodeType: "serviceTask", event: "failed", detail: { error, attempts } });
      await this.audit.record(tx, { tenantId, actorType: "system", action: "flow.failed", targetType: "ticket", targetId: inst.ticketId ?? undefined, metadata: { flowId: flow.id, flowName: flow.name, instanceId: inst.id, nodeId: job.nodeId, error } });
      await this.notices.send(tx, tenantId, { roles: LEADS }, { kind: "flow.failed", title: flow.name, body: job.nodeName, link: `/flows/runs/${inst.id}`, data: { error } });
    });
  }

  // ---------- Ações dentro do AXION: na mesma transação do avanço, então valem uma vez só ----------
  private async act(tx: Tx, inst: Instance, flow: Flow, job: Job, config: Record<string, unknown>, vars: Variables): Promise<Record<string, unknown>> {
    const { tenantId } = inst;
    const ticketId = inst.ticketId!; // conferido antes para as ações que precisam dele
    const ctx = this.systemCtx(tenantId);
    const meta = { via: "flow", flowId: flow.id, flowName: flow.name, instanceId: inst.id, nodeId: job.nodeId };
    const update = async (changes: Record<string, unknown>) => {
      const [cur] = await tx.select().from(tickets).where(eq(tickets.id, ticketId)).limit(1).for("update");
      if (!cur) throw new ActionError("ticket_missing");
      const diff = Object.fromEntries(Object.entries(changes).filter(([k, v]) => JSON.stringify((cur as Record<string, unknown>)[k]) !== JSON.stringify(v)));
      if (Object.keys(diff).length) await this.tickets.updateInTx(tx, ctx, ticketId, { version: cur.version, ...diff } as never, meta, "system");
      return { changed: Object.keys(diff) };
    };
    switch (job.taskType as ActionType) {
      case "ticket.create": {
        const c = config as ActionConfig<"ticket.create">;
        const subject = render(c.subject, vars).trim().slice(0, 300);
        if (!subject) throw new ActionError("empty_subject");
        const t = await this.tickets.createInTx(tx, ctx, { ...c, subject, description: c.description ? render(c.description, vars).slice(0, 50_000) : undefined, channel: "api" }, {}, { metadata: meta });
        if (!inst.ticketId) { // daqui em diante a execução é deste chamado
          await tx.update(flowInstances).set({ ticketId: t.id }).where(eq(flowInstances.id, inst.id));
          inst.ticketId = t.id;
        }
        return { ticketId: t.id, number: t.number };
      }
      case "ticket.update": {
        const { addTags, ...fields } = config as ActionConfig<"ticket.update">;
        const tags = addTags?.length ? { tags: [...new Set([...(vars.ticket as { tags: string[] }).tags, ...addTags])].slice(0, 20) } : {};
        return update({ ...fields, ...tags });
      }
      case "ticket.assign": {
        const c = config as ActionConfig<"ticket.assign">;
        if (c.mode === "person") {
          const [m] = await tx.select({ off: memberships.deactivatedAt }).from(memberships).where(and(eq(memberships.tenantId, tenantId), eq(memberships.identityId, c.assigneeId))).limit(1);
          if (!m || m.off) throw new ActionError("assignee_inactive");
          return { ...(await update({ assigneeId: c.assigneeId })), assigneeId: c.assigneeId };
        }
        const [pick] = await tx.select({ id: teamMembers.identityId }).from(teamMembers)
          .innerJoin(memberships, and(eq(memberships.tenantId, teamMembers.tenantId), eq(memberships.identityId, teamMembers.identityId)))
          .where(and(eq(teamMembers.teamId, c.teamId), sql`${memberships.deactivatedAt} IS NULL`))
          .orderBy(sql`(SELECT count(*) FROM tickets k WHERE k.tenant_id = ${tenantId} AND k.assignee_id = ${teamMembers.identityId} AND k.status NOT IN ('resolved', 'closed', 'cancelled'))`,
            sql`(SELECT max(k.created_at) FROM tickets k WHERE k.tenant_id = ${tenantId} AND k.assignee_id = ${teamMembers.identityId}) NULLS FIRST`).limit(1);
        if (!pick) throw new ActionError("team_empty");
        return { ...(await update({ teamId: c.teamId, assigneeId: pick.id })), assigneeId: pick.id };
      }
      case "ticket.comment": {
        const c = config as ActionConfig<"ticket.comment">;
        const [msg] = await tx.insert(ticketMessages).values({ tenantId, ticketId, visibility: c.visibility, authorType: "system", body: render(c.body, vars) }).returning({ id: ticketMessages.id });
        if (c.visibility === "public") {
          const [about] = await tx.select().from(tickets).where(eq(tickets.id, ticketId)).limit(1);
          if (about) await this.tickets.requester.reply(tx, tenantId, about, render(c.body, vars), msg!.id, null);
        }
        await this.audit.record(tx, { tenantId, actorType: "system", action: "ticket.message_added", targetType: "ticket", targetId: ticketId, metadata: { ...meta, messageId: msg!.id, visibility: c.visibility } });
        return { messageId: msg!.id };
      }
      case "notify": {
        const c = config as ActionConfig<"notify">;
        const t = vars.ticket as { assigneeId: string | null; teamId: string | null } | undefined;
        const team = c.to.includes("team") && t?.teamId ? (await tx.select({ id: teamMembers.identityId }).from(teamMembers).where(eq(teamMembers.teamId, t.teamId))).map((m) => m.id) : [];
        const notice = { kind: "flow.notify", title: render(c.title, vars) || flow.name, body: c.body ? render(c.body, vars).trim() || null : null, link: inst.ticketId && !inst.number ? `/tickets/${inst.ticketId}` : `/flows/runs/${inst.id}`, data: { flowName: flow.name, caseNumber: inst.number ?? undefined } };
        const recipients = await this.notices.send(tx, tenantId, {
          identityIds: [...c.to.filter((x) => x.length === 36), ...(c.to.includes("starter") ? [inst.startedBy] : []), ...(c.to.includes("assignee") ? [t?.assigneeId] : []), ...team],
          roles: [...(c.to.includes("coordinators") ? ["coordinator" as const] : []), ...(c.to.includes("managers") ? LEADS : [])],
        }, notice);
        // Quem pediu e não é da equipe lê o aviso no acompanhamento do caso.
        const message = c.to.includes("starter") && inst.origin !== "team" ? { title: notice.title, body: notice.body } : undefined;
        // Chamado sem responsável, equipe vazia: o aviso não some, vai para a gestão.
        return { ...(message ? { message } : {}), recipients: recipients || message ? recipients : await this.notices.send(tx, tenantId, { roles: LEADS }, notice) };
      }
      case "record.save": {
        const r = await this.records.save(tx, { tenantId, formId: (config as ActionConfig<"record.save">).formId, instanceId: inst.id, recordId: inst.recordId, actorId: inst.startedBy,
          data: (vars.data ?? {}) as Record<string, unknown>, form: processFields(await this.model(tx, inst.versionId)) });
        await this.audit.record(tx, { tenantId, actorType: "system", action: `record.${r.event}`, targetType: "form_record", targetId: r.id, metadata: { ...meta, number: r.number, title: r.title } });
        return { recordId: r.id, number: r.number, title: r.title, event: r.event };
      }
      default: throw new ActionError("unknown_action");
    }
  }

  /** Tarefa de pessoa que passou do SLA da etapa: avisa e, se o desenho pedir, passa para a gestão. */
  async overdue(tenantId: string, jobId: string) {
    await this.sys(tenantId, async (tx) => {
      const l = await this.lock(tx, jobId, ["waiting"]);
      if (!l) return;
      const { inst, job, flow } = l;
      const escalate = (await this.model(tx, inst.versionId)).nodes[job.nodeId]?.config?.onOverdue === "escalate";
      if (escalate) await tx.update(flowJobs).set(owner({ assigneeRole: "manager" })).where(eq(flowJobs.id, jobId));
      await tx.insert(flowSteps).values({ tenantId, instanceId: inst.id, nodeId: job.nodeId, nodeName: job.nodeName, nodeType: "userTask", event: "overdue", detail: { dueAt: job.dueAt, escalated: escalate } });
      await this.audit.record(tx, { tenantId, actorType: "system", action: "flow.task_overdue", targetType: "ticket", targetId: inst.ticketId ?? undefined,
        metadata: { flowId: flow.id, flowName: flow.name, instanceId: inst.id, nodeId: job.nodeId, task: job.nodeName, escalated: escalate } });
      const [t] = inst.ticketId ? await tx.select({ number: tickets.number }).from(tickets).where(eq(tickets.id, inst.ticketId)).limit(1) : [];
      await this.tellOwner(tx, tenantId, job, { kind: "flow.task_overdue", title: job.nodeName ?? flow.name, body: inst.title, link: this.taskLink(inst, jobId),
        data: { caseNumber: inst.number ?? undefined, flowName: flow.name, ticketNumber: t?.number, jobId, escalated: escalate } }, true);
    });
  }
}
