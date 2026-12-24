import { BadRequestException, ConflictException, ForbiddenException, Injectable, UnprocessableEntityException } from "@nestjs/common";
import { and, asc, desc, eq, inArray, isNull, lt, ne, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { BpmnValidationError, checkFlow, FLOW_LOCALES, flowReferences, listTemplates, parseBpmn, TEMPLATE_KEYS, templateXml, type FlowIssue, type FlowLocale, type InstanceState } from "@axion/flow";
import {
  aiApprovals, clientOrgs, flowInstances, flowJobs, flows, flowSteps, flowVersions, identities, memberships, serviceCategories, teams, tickets, webhookEndpoints, type Db, type Tx,
} from "@axion/db";
import { AuditService } from "../audit/audit.service.js";
import { notFound } from "../common/errors.js";
import { MANAGERS, type TenantCtx } from "../common/tenant.guard.js";
import { InjectDb } from "../db/db.module.js";
import { ItsmBase } from "../itsm/itsm.base.js";
import { requireModule } from "../platform/modules.js";
import { FlowRuntime } from "./flow.runtime.js";

const xml = z.string().min(1).max(500_000);
export const createFlowSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(), description: z.string().trim().max(2000).optional(),
  template: z.enum(TEMPLATE_KEYS).default("blank"), locale: z.enum(FLOW_LOCALES).default("pt-BR"), xml: xml.optional(),
});
export const updateFlowSchema = z.object({
  rev: z.number().int().positive(), name: z.string().trim().min(1).max(160).optional(), description: z.string().trim().max(2000).nullable().optional(), xml: xml.optional(),
});
export const publishSchema = z.object({ rev: z.number().int().positive() });
export const validateSchema = z.object({ xml });
export const runSchema = z.object({ ticketId: z.uuid() });
export const instancesSchema = z.object({
  flowId: z.uuid().optional(), ticketId: z.uuid().optional(), status: z.enum(["running", "completed", "failed", "cancelled"]).optional(),
  before: z.uuid().optional(), limit: z.coerce.number().int().min(1).max(100).default(50),
});
export const tasksSchema = z.object({ scope: z.enum(["mine", "all"]).default("mine"), ticketId: z.uuid().optional() });
export const completeSchema = z.object({ outcome: z.string().max(40).optional(), comment: z.string().trim().max(2000).optional() });
export type CreateFlow = z.infer<typeof createFlowSchema>;
export type UpdateFlow = z.infer<typeof updateFlowSchema>;
export type InstancesFilter = z.infer<typeof instancesSchema>;
export type TasksFilter = z.infer<typeof tasksSchema>;
export type CompleteTask = z.infer<typeof completeSchema>;

const LIST = { id: flows.id, name: flows.name, description: flows.description, status: flows.status, triggerType: flows.triggerType, triggerConfig: flows.triggerConfig,
  templateKey: flows.templateKey, rev: flows.rev, createdAt: flows.createdAt, updatedAt: flows.updatedAt, version: flowVersions.version, publishedAt: flowVersions.publishedAt };

@Injectable()
export class FlowService extends ItsmBase {
  constructor(@InjectDb() db: Db, audit: AuditService, private readonly runtime: FlowRuntime) { super(db, audit); }

  /** Tudo do Flow exige o módulo ligado para a organização. */
  private on<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>) {
    return this.tx(ctx, async (tx) => { await requireModule(tx, ctx.tenantId, "flow"); return fn(tx); });
  }

  templates(locale: FlowLocale) { return listTemplates(locale); }

  list(ctx: TenantCtx) {
    return this.on(ctx, (tx) => {
      const count = (s: string) => sql<number>`(SELECT count(*)::int FROM flow_instances i WHERE i.tenant_id = flows.tenant_id AND i.flow_id = flows.id AND i.status = ${s})`;
      return tx.select({ ...LIST, running: count("running"), failed: count("failed"), completed: count("completed"),
        lastRunAt: sql<string | null>`(SELECT max(i.started_at) FROM flow_instances i WHERE i.tenant_id = flows.tenant_id AND i.flow_id = flows.id)`,
      }).from(flows).leftJoin(flowVersions, eq(flowVersions.id, flows.activeVersionId)).where(ne(flows.status, "archived")).orderBy(asc(flows.name)).limit(500);
    });
  }

  get(ctx: TenantCtx, id: string) {
    return this.on(ctx, async (tx) => {
      const [f] = await tx.select({ ...LIST, draftXml: flows.draftXml, activeXml: flowVersions.xml }).from(flows).leftJoin(flowVersions, eq(flowVersions.id, flows.activeVersionId)).where(eq(flows.id, id)).limit(1);
      if (!f) throw notFound("flow");
      const versions = await tx.select({ id: flowVersions.id, version: flowVersions.version, publishedAt: flowVersions.publishedAt, publishedBy: identities.name })
        .from(flowVersions).leftJoin(identities, eq(identities.id, flowVersions.publishedBy)).where(eq(flowVersions.flowId, id)).orderBy(desc(flowVersions.version)).limit(100);
      const { activeXml, ...flow } = f;
      return { ...flow, hasUnpublishedChanges: activeXml !== f.draftXml, versions, issues: await this.issues(tx, f.draftXml) };
    });
  }

  create(ctx: TenantCtx, input: CreateFlow) {
    return this.on(ctx, async (tx) => {
      const t = listTemplates(input.locale).find((x) => x.key === input.template)!;
      const [row] = await tx.insert(flows).values({
        tenantId: ctx.tenantId, name: input.name ?? t.name, description: input.description ?? (input.xml || input.template === "blank" ? null : t.description),
        draftXml: input.xml ?? templateXml(input.template, input.locale), templateKey: input.xml ? null : input.template, createdBy: ctx.identityId, updatedBy: ctx.identityId,
      }).returning({ id: flows.id, name: flows.name, rev: flows.rev, status: flows.status });
      await this.log(tx, ctx, "flow.created", "flow", row!.id, { name: row!.name, template: input.xml ? undefined : input.template });
      return row!;
    });
  }

  private async locked(tx: Tx, id: string, rev?: number) {
    const [f] = await tx.select().from(flows).where(eq(flows.id, id)).limit(1).for("update");
    if (!f || f.status === "archived") throw notFound("flow");
    if (rev !== undefined && f.rev !== rev) throw new ConflictException({ code: "version_conflict", currentRev: f.rev });
    return f;
  }

  /** Salva o rascunho. Não afeta a versão que está rodando. */
  update(ctx: TenantCtx, id: string, input: UpdateFlow) {
    return this.on(ctx, async (tx) => {
      const f = await this.locked(tx, id, input.rev);
      const [row] = await tx.update(flows).set({ name: input.name, description: input.description, draftXml: input.xml, rev: f.rev + 1, updatedBy: ctx.identityId })
        .where(eq(flows.id, id)).returning({ id: flows.id, name: flows.name, rev: flows.rev, updatedAt: flows.updatedAt });
      await this.log(tx, ctx, "flow.updated", "flow", id, { fields: Object.keys(input).filter((k) => k !== "rev") });
      return { ...row!, issues: await this.issues(tx, input.xml ?? f.draftXml) };
    });
  }

  validate(ctx: TenantCtx, source: string) { return this.on(ctx, async (tx) => ({ issues: await this.issues(tx, source) })); }

  private async issues(tx: Tx, source: string): Promise<FlowIssue[]> { return (await this.inspect(tx, source)).issues; }

  private async inspect(tx: Tx, source: string) {
    let model;
    try { model = parseBpmn(source); } catch (e) {
      if (e instanceof BpmnValidationError) return { issues: e.issues, trigger: null };
      throw e;
    }
    const r = checkFlow(model);
    // Cadastro apagado, desativado ou de outra organização (a RLS esconde): acusa antes de publicar.
    const refs = flowReferences(model);
    const ids = (k: (typeof refs)[number]["kind"]) => [...new Set(refs.filter((x) => x.kind === k).map((x) => x.id))];
    const found = new Set<string>();
    const add = (rows: { id: string }[]) => rows.forEach((x) => found.add(x.id));
    if (ids("team").length) add(await tx.select({ id: teams.id }).from(teams).where(inArray(teams.id, ids("team"))));
    if (ids("category").length) add(await tx.select({ id: serviceCategories.id }).from(serviceCategories).where(inArray(serviceCategories.id, ids("category"))));
    if (ids("client").length) add(await tx.select({ id: clientOrgs.id }).from(clientOrgs).where(inArray(clientOrgs.id, ids("client"))));
    if (ids("endpoint").length) add(await tx.select({ id: webhookEndpoints.id }).from(webhookEndpoints).where(and(inArray(webhookEndpoints.id, ids("endpoint")), eq(webhookEndpoints.enabled, true))));
    if (ids("member").length) add(await tx.select({ id: memberships.identityId }).from(memberships)
      .where(and(sql`${memberships.tenantId} = app_tenant_id()`, inArray(memberships.identityId, ids("member")), isNull(memberships.deactivatedAt), ne(memberships.role, "requester"))));
    return { issues: [...r.issues, ...refs.filter((x) => !found.has(x.id)).map((x) => ({ code: "unknown_reference", nodeId: x.nodeId, detail: x.kind }))], trigger: r.trigger };
  }

  /** Publica o rascunho como nova versão e liga o fluxo. O que já está rodando termina na versão em que começou. */
  publish(ctx: TenantCtx, id: string, rev: number) {
    return this.on(ctx, async (tx) => {
      const f = await this.locked(tx, id, rev);
      const { issues, trigger } = await this.inspect(tx, f.draftXml);
      if (issues.length || !trigger) throw new UnprocessableEntityException({ code: "flow_invalid", issues });
      const [{ n }] = await tx.select({ n: sql<number>`coalesce(max(${flowVersions.version}), 0)::int + 1` }).from(flowVersions).where(eq(flowVersions.flowId, id)) as [{ n: number }];
      const [v] = await tx.insert(flowVersions).values({ tenantId: ctx.tenantId, flowId: id, version: n, xml: f.draftXml, triggerType: trigger.type, triggerConfig: trigger.config, publishedBy: ctx.identityId }).returning({ id: flowVersions.id });
      const [row] = await tx.update(flows).set({ status: "active", activeVersionId: v!.id, triggerType: trigger.type, triggerConfig: trigger.config, rev: f.rev + 1, updatedBy: ctx.identityId })
        .where(eq(flows.id, id)).returning({ id: flows.id, status: flows.status, rev: flows.rev });
      await this.log(tx, ctx, "flow.published", "flow", id, { name: f.name, version: n, trigger: trigger.type });
      return { ...row!, version: n };
    });
  }

  setStatus(ctx: TenantCtx, id: string, status: "active" | "paused" | "archived") {
    return this.on(ctx, async (tx) => {
      const f = await this.locked(tx, id);
      if (status !== "archived" && !f.activeVersionId) throw new ConflictException({ code: "flow_not_published" });
      const [row] = await tx.update(flows).set({ status, rev: f.rev + 1, updatedBy: ctx.identityId }).where(eq(flows.id, id)).returning({ id: flows.id, status: flows.status, rev: flows.rev });
      await this.log(tx, ctx, `flow.${status === "active" ? "resumed" : status}`, "flow", id, { name: f.name });
      return row!;
    });
  }

  /** Copia uma versão publicada para o rascunho. Só passa a valer quando publicar. */
  restore(ctx: TenantCtx, id: string, version: number) {
    return this.on(ctx, async (tx) => {
      const f = await this.locked(tx, id);
      const [v] = await tx.select({ xml: flowVersions.xml }).from(flowVersions).where(and(eq(flowVersions.flowId, id), eq(flowVersions.version, version))).limit(1);
      if (!v) throw notFound("flow_version");
      const [row] = await tx.update(flows).set({ draftXml: v.xml, rev: f.rev + 1, updatedBy: ctx.identityId }).where(eq(flows.id, id)).returning({ id: flows.id, rev: flows.rev });
      await this.log(tx, ctx, "flow.restored", "flow", id, { version });
      return row!;
    });
  }

  /** Roda agora num chamado. Fluxo de gatilho manual: qualquer pessoa da equipe; os demais, só a gestão (teste). */
  run(ctx: TenantCtx, id: string, ticketId: string) {
    return this.on(ctx, async (tx) => {
      const [f] = await tx.select().from(flows).where(eq(flows.id, id)).limit(1);
      if (!f || f.status === "archived") throw notFound("flow");
      if (f.status !== "active") throw new ConflictException({ code: "flow_not_active" });
      if (f.triggerType === "webhook.received") throw new ConflictException({ code: "webhook_only" });
      if (f.triggerType !== "manual" && !MANAGERS.includes(ctx.role)) throw new ForbiddenException({ code: "forbidden_role" });
      const [t] = await tx.select({ id: tickets.id }).from(tickets).where(eq(tickets.id, ticketId)).limit(1);
      if (!t) throw notFound("ticket");
      const instanceId = await this.runtime.start(tx, ctx.tenantId, f, f.activeVersionId!, { ticketId, triggerType: "manual", startedBy: ctx.identityId, ip: ctx.ip,
        vars: { ticket: await this.runtime.ticketVars(tx, ticketId), event: { type: "manual" } } });
      if (!instanceId) throw new ConflictException({ code: "already_running" });
      return { instanceId };
    });
  }

  // ---------- Execuções ----------
  instances(ctx: TenantCtx, f: InstancesFilter) {
    return this.on(ctx, async (tx) => {
      const w: SQL[] = [];
      if (f.flowId) w.push(eq(flowInstances.flowId, f.flowId));
      if (f.ticketId) w.push(eq(flowInstances.ticketId, f.ticketId));
      if (f.status) w.push(eq(flowInstances.status, f.status));
      if (f.before) w.push(lt(flowInstances.id, f.before));
      const items = await tx.select({
        id: flowInstances.id, flowId: flowInstances.flowId, flowName: flows.name, version: flowVersions.version, status: flowInstances.status, triggerType: flowInstances.triggerType,
        ticketId: flowInstances.ticketId, ticketNumber: tickets.number, ticketSubject: tickets.subject, error: flowInstances.error, startedAt: flowInstances.startedAt, finishedAt: flowInstances.finishedAt,
        waitingOn: sql<{ name: string | null; kind: string; nodeId: string }[] | null>`(SELECT jsonb_agg(jsonb_build_object('name', j.node_name, 'kind', j.kind, 'nodeId', j.node_id) ORDER BY j.id) FROM flow_jobs j
          WHERE j.tenant_id = flow_instances.tenant_id AND j.instance_id = flow_instances.id AND j.status IN ('queued', 'running', 'waiting', 'failed'))`,
      }).from(flowInstances).innerJoin(flows, eq(flows.id, flowInstances.flowId)).innerJoin(flowVersions, eq(flowVersions.id, flowInstances.versionId))
        .leftJoin(tickets, eq(tickets.id, flowInstances.ticketId)).where(and(...w)).orderBy(desc(flowInstances.id)).limit(f.limit);
      return { items, nextBefore: items.length === f.limit ? items.at(-1)!.id : null };
    });
  }

  instance(ctx: TenantCtx, id: string) {
    return this.on(ctx, async (tx) => {
      const starter = alias(identities, "starter");
      const [i] = await tx.select({
        id: flowInstances.id, flowId: flowInstances.flowId, flowName: flows.name, version: flowVersions.version, xml: flowVersions.xml, status: flowInstances.status, triggerType: flowInstances.triggerType,
        ticketId: flowInstances.ticketId, ticketNumber: tickets.number, ticketSubject: tickets.subject, startedBy: starter.name, error: flowInstances.error, startedAt: flowInstances.startedAt,
        finishedAt: flowInstances.finishedAt, state: flowInstances.state,
      }).from(flowInstances).innerJoin(flows, eq(flows.id, flowInstances.flowId)).innerJoin(flowVersions, eq(flowVersions.id, flowInstances.versionId))
        .leftJoin(tickets, eq(tickets.id, flowInstances.ticketId)).leftJoin(starter, eq(starter.id, flowInstances.startedBy)).where(eq(flowInstances.id, id)).limit(1);
      if (!i) throw notFound("flow_instance");
      const steps = await tx.select({ id: flowSteps.id, nodeId: flowSteps.nodeId, nodeName: flowSteps.nodeName, nodeType: flowSteps.nodeType, event: flowSteps.event, detail: flowSteps.detail, actorName: identities.name, createdAt: flowSteps.createdAt })
        .from(flowSteps).leftJoin(identities, eq(identities.id, flowSteps.actorId)).where(eq(flowSteps.instanceId, id)).orderBy(asc(flowSteps.seq)).limit(2000);
      const jobs = await tx.select({ id: flowJobs.id, nodeId: flowJobs.nodeId, nodeName: flowJobs.nodeName, kind: flowJobs.kind, taskType: flowJobs.taskType, status: flowJobs.status, attempts: flowJobs.attempts,
        runAfter: flowJobs.runAfter, dueAt: flowJobs.dueAt, overdueAt: flowJobs.overdueAt, assigneeRole: flowJobs.assigneeRole, assigneeName: identities.name, messageName: flowJobs.messageName, approvalId: flowJobs.approvalId, error: flowJobs.error })
        .from(flowJobs).leftJoin(identities, eq(identities.id, flowJobs.assigneeId)).where(and(eq(flowJobs.instanceId, id), inArray(flowJobs.status, ["queued", "running", "waiting", "failed"]))).orderBy(asc(flowJobs.id));
      const { state, ...rest } = i;
      return { ...rest, steps, jobs, event: (state as InstanceState).variables.event ?? null };
    });
  }

  private async lockInstance(tx: Tx, id: string) {
    const [i] = await tx.select().from(flowInstances).where(eq(flowInstances.id, id)).limit(1).for("update");
    if (!i) throw notFound("flow_instance");
    return i;
  }

  cancel(ctx: TenantCtx, id: string) {
    return this.on(ctx, async (tx) => {
      // Mesma ordem de travas de quem decide a aprovação (aprovação, depois trabalho): sem deadlock entre os dois.
      const pending = await tx.select({ id: flowJobs.approvalId }).from(flowJobs).where(and(eq(flowJobs.instanceId, id), eq(flowJobs.kind, "approval"), eq(flowJobs.status, "waiting")));
      const ids = pending.map((p) => p.id).filter((x): x is string => !!x);
      if (ids.length) await tx.update(aiApprovals).set({ status: "expired", decidedAt: new Date() }).where(and(inArray(aiApprovals.id, ids), eq(aiApprovals.status, "pending")));
      const i = await this.lockInstance(tx, id);
      if (i.status !== "running" && i.status !== "failed") throw new ConflictException({ code: "not_running", status: i.status });
      await tx.update(flowJobs).set({ status: "cancelled", finishedAt: new Date(), runAfter: null }).where(and(eq(flowJobs.instanceId, id), inArray(flowJobs.status, ["queued", "running", "waiting", "failed"])));
      await tx.update(flowInstances).set({ status: "cancelled", finishedAt: new Date() }).where(eq(flowInstances.id, id));
      await tx.insert(flowSteps).values({ tenantId: ctx.tenantId, instanceId: id, event: "cancelled", actorId: ctx.identityId });
      await this.log(tx, ctx, "flow.cancelled", i.ticketId ? "ticket" : "flow", i.ticketId ?? i.flowId, { flowId: i.flowId, instanceId: id });
      return { id, status: "cancelled" as const };
    });
  }

  /** Execução parada por erro: tenta de novo a etapa que falhou. */
  retry(ctx: TenantCtx, id: string) {
    return this.on(ctx, async (tx) => {
      const i = await this.lockInstance(tx, id);
      if (i.status !== "failed") throw new ConflictException({ code: "not_failed", status: i.status });
      const [other] = i.ticketId ? await tx.select({ id: flowInstances.id }).from(flowInstances)
        .where(and(eq(flowInstances.flowId, i.flowId), eq(flowInstances.ticketId, i.ticketId), eq(flowInstances.status, "running"))).limit(1) : [];
      if (other) throw new ConflictException({ code: "already_running" });
      await tx.update(flowInstances).set({ status: "running", error: null }).where(eq(flowInstances.id, id));
      const jobs = await tx.update(flowJobs).set({ status: "queued", attempts: 0, error: null, runAfter: new Date() }).where(and(eq(flowJobs.instanceId, id), eq(flowJobs.status, "failed"))).returning({ nodeId: flowJobs.nodeId, nodeName: flowJobs.nodeName });
      await tx.insert(flowSteps).values(jobs.map((j) => ({ tenantId: ctx.tenantId, instanceId: id, ...j, nodeType: "serviceTask", event: "retried" as const, actorId: ctx.identityId })));
      await this.log(tx, ctx, "flow.retried", i.ticketId ? "ticket" : "flow", i.ticketId ?? i.flowId, { flowId: i.flowId, instanceId: id });
      return { id, status: "running" as const };
    });
  }

  // ---------- Tarefas de pessoa ----------
  private mine(ctx: TenantCtx) {
    // Gestão também responde pelas tarefas de coordenação: em equipe pequena o papel pode não ter ninguém.
    const roles = MANAGERS.includes(ctx.role) ? (["admin", "manager", "coordinator"] as const) : [ctx.role];
    return or(eq(flowJobs.assigneeId, ctx.identityId), and(isNull(flowJobs.assigneeId), inArray(flowJobs.assigneeRole, [...roles])))!;
  }

  tasks(ctx: TenantCtx, f: TasksFilter) {
    return this.on(ctx, async (tx) => {
      const mine = this.mine(ctx);
      const manager = MANAGERS.includes(ctx.role);
      return tx.select({ id: flowJobs.id, instanceId: flowJobs.instanceId, flowId: flowInstances.flowId, flowName: flows.name, name: flowJobs.nodeName, instructions: flowJobs.instructions, outcomes: flowJobs.outcomes,
        assigneeId: flowJobs.assigneeId, assigneeName: identities.name, assigneeRole: flowJobs.assigneeRole, dueAt: flowJobs.dueAt, overdueAt: flowJobs.overdueAt, createdAt: flowJobs.createdAt,
        ticketId: flowJobs.ticketId, ticketNumber: tickets.number, ticketSubject: tickets.subject, canComplete: manager ? sql<boolean>`true` : sql<boolean>`${mine}` })
        .from(flowJobs).innerJoin(flowInstances, eq(flowInstances.id, flowJobs.instanceId)).innerJoin(flows, eq(flows.id, flowInstances.flowId))
        .leftJoin(tickets, eq(tickets.id, flowJobs.ticketId)).leftJoin(identities, eq(identities.id, flowJobs.assigneeId))
        .where(and(eq(flowJobs.kind, "task"), eq(flowJobs.status, "waiting"), eq(flowInstances.status, "running"), f.ticketId ? eq(flowJobs.ticketId, f.ticketId) : undefined, f.scope === "mine" ? mine : undefined))
        .orderBy(sql`${flowJobs.dueAt} ASC NULLS LAST`, asc(flowJobs.createdAt)).limit(200);
    });
  }

  completeTask(ctx: TenantCtx, id: string, input: CompleteTask) {
    return this.on(ctx, async (tx) => {
      const [seen] = await tx.select({ kind: flowJobs.kind, status: flowJobs.status }).from(flowJobs).where(eq(flowJobs.id, id)).limit(1);
      if (!seen || seen.kind !== "task") throw notFound("flow_task");
      const l = await this.runtime.lock(tx, id, ["waiting"]);
      if (!l) throw new ConflictException({ code: "already_done" });
      const [allowed] = MANAGERS.includes(ctx.role) ? [{}] : await tx.select({ id: flowJobs.id }).from(flowJobs).where(and(eq(flowJobs.id, id), this.mine(ctx))).limit(1);
      if (!allowed) throw new ForbiddenException({ code: "not_your_task" });
      const keys = l.job.outcomes?.map((o) => o.key);
      const outcome = input.outcome ?? (keys ? undefined : "done");
      if (!outcome || (keys ? !keys.includes(outcome) : outcome !== "done")) throw new BadRequestException({ code: "invalid_outcome", outcomes: keys ?? ["done"] });
      await this.runtime.complete(tx, l.inst, l.flow, l.job, { outcome, comment: input.comment ?? null, by: ctx.identityId }, ctx.identityId);
      await this.log(tx, ctx, "flow.task_completed", l.inst.ticketId ? "ticket" : "flow", l.inst.ticketId ?? l.flow.id,
        { flowId: l.flow.id, flowName: l.flow.name, instanceId: l.inst.id, task: l.job.nodeName, outcome, comment: input.comment });
      return { id, outcome };
    });
  }
}
