import { randomUUID } from "node:crypto";
import { BadRequestException, ConflictException, ForbiddenException, Injectable, UnprocessableEntityException } from "@nestjs/common";
import { and, asc, desc, eq, ilike, inArray, isNull, lt, ne, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import {
  BpmnValidationError, checkCall, checkFlow, checkRecordSave, FLOW_KINDS, FLOW_LOCALES, flowReferences, requesterNodes, formOf, ownerSchema, listTemplates, mergeForm, checkExternal, parseBpmn, processFields, render, TEMPLATE_KEYS, templateXml, trailOf, processXml, validateForm,
  type FieldError, type FlowIssue, type FlowKind, type FlowLocale, type FormField, type FormSpec, type InstanceState, type TaskConfig, type Variables,
} from "@axion/flow";
import {
  aiApprovals, clientOrgs, flowAccess, flowFiles, flowInstances, flowJobs, flows, flowSteps, flowVersions, formRecords, forms, formVersions, identities, memberships, serviceCategories, teams, tenants, tickets, webhookEndpoints, type Db, type Tx,
} from "@axion/db";
import { AuditService } from "../audit/audit.service.js";
import { notFound } from "../common/errors.js";
import { MANAGERS, type Role, type TenantCtx } from "../common/tenant.guard.js";
import { InjectDb } from "../db/db.module.js";
import { AttachmentStore } from "../desk/attachment-store.js";
import { ItsmBase } from "../itsm/itsm.base.js";
import { requireModule } from "../platform/modules.js";
import { FlowRuntime, REQUESTER_OWNER, type Requester } from "./flow.runtime.js";
import { canSeeRecord, recordChanges } from "./records.js";

const xml = z.string().min(1).max(500_000);
export const createFlowSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(), description: z.string().trim().max(2000).optional(),
  template: z.enum(TEMPLATE_KEYS).optional(), locale: z.enum(FLOW_LOCALES).default("pt-BR"), xml: xml.optional(),
  /** Só com `xml`: o modelo já sabe o seu tipo. */
  kind: z.enum(FLOW_KINDS).default("automation"),
  /** Processo novo que começa por este formulário da biblioteca. */
  formId: z.uuid().optional(),
});
export const updateFlowSchema = z.object({
  rev: z.number().int().positive(), name: z.string().trim().min(1).max(160).optional(), description: z.string().trim().max(2000).nullable().optional(), xml: xml.optional(),
});
export const publishSchema = z.object({ rev: z.number().int().positive() });
export const validateSchema = z.object({ xml, kind: z.enum(FLOW_KINDS).optional() });
export const listSchema = z.object({ kind: z.enum(FLOW_KINDS).optional() });
/** O conteúdo é conferido contra o formulário da etapa. */
const formData = z.record(z.string().max(80), z.unknown());
export const startSchema = z.object({ data: formData.default({}) });
export const runSchema = z.object({ ticketId: z.uuid() });
export const instancesSchema = z.object({
  kind: z.enum(FLOW_KINDS).optional(), flowId: z.uuid().optional(), ticketId: z.uuid().optional(), status: z.enum(["running", "completed", "failed", "cancelled"]).optional(),
  /** Número, título ou quem iniciou. */
  q: z.string().trim().max(100).optional(), late: z.enum(["true", "false"]).transform((v) => v === "true").optional(),
  before: z.uuid().optional(), limit: z.coerce.number().int().min(1).max(100).default(50),
});
export const tasksSchema = z.object({ scope: z.enum(["mine", "all", "done"]).default("mine"), instanceId: z.uuid().optional(), ticketId: z.uuid().optional() });
export const completeSchema = z.object({ outcome: z.string().max(40).optional(), comment: z.string().trim().max(2000).optional(), data: formData.default({}) });
/** `to`: papel, "team:<id>", id da pessoa ou "me" para assumir. */
export const reassignSchema = z.object({ to: z.union([ownerSchema, z.literal("me")]), comment: z.string().trim().max(2000).optional() });
export type ReassignTask = z.infer<typeof reassignSchema>;
export type CreateFlow = z.infer<typeof createFlowSchema>;
export type UpdateFlow = z.infer<typeof updateFlowSchema>;
export type InstancesFilter = z.infer<typeof instancesSchema>;
export type TasksFilter = z.infer<typeof tasksSchema>;
export type CompleteTask = z.infer<typeof completeSchema>;

/** Gestão e coordenação distribuem tarefas; as demais pessoas só passam adiante as suas. */
const DISTRIBUTES: Role[] = [...MANAGERS, "coordinator"];
const LIST = { id: flows.id, kind: flows.kind, name: flows.name, description: flows.description, status: flows.status, triggerType: flows.triggerType, triggerConfig: flows.triggerConfig,
  templateKey: flows.templateKey, formId: flows.formId, rev: flows.rev, createdAt: flows.createdAt, updatedAt: flows.updatedAt, version: flowVersions.version, publishedAt: flowVersions.publishedAt };

/** Chave do link público ligado, só para a gestão, que é quem abre o processo para fora. */
const linkOf = (ctx: TenantCtx) => ({ linkKey: MANAGERS.includes(ctx.role) ? sql<string | null>`(SELECT a.link_key FROM flow_access a WHERE a.tenant_id = flows.tenant_id AND a.flow_id = flows.id AND a.link)` : sql<string | null>`NULL` });

@Injectable()
export class FlowService extends ItsmBase {
  constructor(@InjectDb() db: Db, audit: AuditService, private readonly runtime: FlowRuntime, private readonly store: AttachmentStore) { super(db, audit); }

  /** Tudo do Flow exige o módulo ligado para a organização. */
  private on<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>) {
    return this.tx(ctx, async (tx) => { await requireModule(tx, ctx.tenantId, "flow"); return fn(tx); });
  }

  templates(locale: FlowLocale, kind?: FlowKind) { return listTemplates(locale).filter((t) => !kind || t.kind === kind); }

  /**
   * Dados de um caso podem ser sensíveis: a gestão e a coordenação veem todos; as demais pessoas, os que iniciaram e
   * os que têm ou tiveram tarefa sua. Automação de chamado segue visível à equipe, como o próprio chamado.
   */
  private visible(ctx: TenantCtx): SQL | undefined {
    if (ctx.role !== "technician") return undefined;
    return or(eq(flows.kind, "automation"), eq(flowInstances.startedBy, ctx.identityId),
      sql`EXISTS (SELECT 1 FROM flow_steps s WHERE s.tenant_id = ${flowInstances.tenantId} AND s.instance_id = ${flowInstances.id} AND s.actor_id = ${ctx.identityId})`, // agiu no caso, como quem repassou
      sql`EXISTS (SELECT 1 FROM flow_jobs p WHERE p.tenant_id = ${flowInstances.tenantId} AND p.instance_id = ${flowInstances.id}
      AND p.kind = 'task' AND (p.assignee_id = ${ctx.identityId} OR p.completed_by = ${ctx.identityId} OR (p.assignee_id IS NULL AND p.assignee_role = ${ctx.role})
        OR EXISTS (SELECT 1 FROM team_members tm WHERE tm.tenant_id = p.tenant_id AND tm.team_id = p.assignee_team_id AND tm.identity_id = ${ctx.identityId})))`);
  }

  list(ctx: TenantCtx, kind?: FlowKind) {
    return this.on(ctx, (tx) => {
      const count = (s: string) => sql<number>`(SELECT count(*)::int FROM flow_instances i WHERE i.tenant_id = flows.tenant_id AND i.flow_id = flows.id AND i.status = ${s})`;
      return tx.select({ ...LIST, ...linkOf(ctx), running: count("running"), failed: count("failed"), completed: count("completed"),
        lastRunAt: sql<string | null>`(SELECT max(i.started_at) FROM flow_instances i WHERE i.tenant_id = flows.tenant_id AND i.flow_id = flows.id)`,
      }).from(flows).leftJoin(flowVersions, eq(flowVersions.id, flows.activeVersionId)).where(and(ne(flows.status, "archived"), kind ? eq(flows.kind, kind) : undefined)).orderBy(asc(flows.name)).limit(500);
    });
  }

  get(ctx: TenantCtx, id: string) {
    return this.on(ctx, async (tx) => {
      const [f] = await tx.select({ ...LIST, ...linkOf(ctx), draftXml: flows.draftXml, activeXml: flowVersions.xml }).from(flows).leftJoin(flowVersions, eq(flowVersions.id, flows.activeVersionId)).where(eq(flows.id, id)).limit(1);
      if (!f) throw notFound("flow");
      const versions = await tx.select({ id: flowVersions.id, version: flowVersions.version, publishedAt: flowVersions.publishedAt, publishedBy: identities.name })
        .from(flowVersions).leftJoin(identities, eq(identities.id, flowVersions.publishedBy)).where(eq(flowVersions.flowId, id)).orderBy(desc(flowVersions.version)).limit(100);
      const { activeXml, ...flow } = f;
      return { ...flow, usedBy: await this.callers(tx, id), hasUnpublishedChanges: activeXml !== f.draftXml, versions, issues: await this.issues(tx, f.draftXml, f.kind, f.id) };
    });
  }

  create(ctx: TenantCtx, input: CreateFlow) {
    return this.on(ctx, async (tx) => {
      if (input.formId) {
        const [f] = await tx.select({ name: forms.name, version: formVersions.version, spec: formVersions.spec }).from(forms).innerJoin(formVersions, eq(formVersions.id, forms.activeVersionId))
          .where(and(eq(forms.id, input.formId), eq(forms.status, "active"))).limit(1);
        if (!f) throw notFound("form");
        input = { ...input, name: input.name ?? f.name, kind: "process", xml: processXml({ name: f.name, formId: input.formId, version: f.version, fields: (f.spec as FormSpec).fields, locale: input.locale }) };
      }
      const template = input.template ?? (input.kind === "process" ? "process_blank" : "blank");
      const t = listTemplates(input.locale).find((x) => x.key === template)!;
      const blank = template === "blank" || template === "process_blank";
      const [row] = await tx.insert(flows).values({
        tenantId: ctx.tenantId, name: input.name ?? t.name, description: input.description ?? (input.xml || blank ? null : t.description), kind: input.xml ? input.kind : t.kind,
        draftXml: input.xml ?? templateXml(template, input.locale), templateKey: input.xml ? null : template, createdBy: ctx.identityId, updatedBy: ctx.identityId,
      }).returning({ id: flows.id, name: flows.name, rev: flows.rev, status: flows.status });
      await this.log(tx, ctx, "flow.created", "flow", row!.id, { name: row!.name, template: input.xml ? undefined : template, formId: input.formId });
      return row!;
    });
  }

  private async locked(tx: Tx, id: string, rev?: number) {
    const [f] = await tx.select().from(flows).where(eq(flows.id, id)).limit(1).for("update");
    if (!f || f.status === "archived") throw notFound("flow");
    if (f.formId) throw new ConflictException({ code: "form_managed", formId: f.formId }); // quem mantém o desenho é o formulário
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
      return { ...row!, issues: await this.issues(tx, input.xml ?? f.draftXml, f.kind, id) };
    });
  }

  validate(ctx: TenantCtx, source: string, kind?: FlowKind) { return this.on(ctx, async (tx) => ({ issues: await this.issues(tx, source, kind) })); }

  private async issues(tx: Tx, source: string, kind?: FlowKind, flowId?: string): Promise<FlowIssue[]> { return (await this.inspect(tx, source, kind, flowId)).issues; }

  private async inspect(tx: Tx, source: string, kind?: FlowKind, flowId?: string) {
    let model;
    try { model = parseBpmn(source); } catch (e) {
      if (e instanceof BpmnValidationError) return { issues: e.issues, trigger: null };
      throw e;
    }
    const r = checkFlow(model, kind);
    const saves = Object.values(model.nodes).filter((n) => n.taskType === "record.save" && z.uuid().safeParse(n.config?.formId).success);
    for (const n of saves) {
      const [v] = await tx.select({ spec: formVersions.spec }).from(forms).innerJoin(formVersions, eq(formVersions.id, forms.activeVersionId)).where(and(eq(forms.id, String(n.config!.formId)), eq(forms.status, "active"))).limit(1);
      if (v) r.issues.push(...checkRecordSave(model, n.id, (v.spec as FormSpec).fields));
    }
    const own = processFields(model);
    for (const n of Object.values(model.nodes)) {
      const target = n.type === "callActivity" && z.uuid().safeParse(n.config?.flowId).success ? String(n.config!.flowId) : null;
      if (!target) continue;
      if (target === flowId) { r.issues.push({ code: "self_call", nodeId: n.id }); continue; }
      const child = await this.contractOf(tx, target);
      if (child) r.issues.push(...checkCall(own, n, child));
    }
    const [open] = flowId ? await tx.select({ id: flowAccess.flowId }).from(flowAccess).where(and(eq(flowAccess.flowId, flowId), or(flowAccess.portal, flowAccess.link))).limit(1) : [];
    if (open) r.issues.push(...checkExternal(model));
    return { issues: [...r.issues, ...(await this.missing(tx, flowReferences(model)))], trigger: r.trigger };
  }

  /** Cadastro apagado, desativado ou de outra organização (a RLS esconde): acusa antes de publicar. */
  async missing(tx: Tx, refs: ReturnType<typeof flowReferences>): Promise<FlowIssue[]> {
    const ids = (k: (typeof refs)[number]["kind"]) => [...new Set(refs.filter((x) => x.kind === k).map((x) => x.id))];
    const found = new Set<string>();
    const add = (rows: { id: string }[]) => rows.forEach((x) => found.add(x.id));
    if (ids("team").length) add(await tx.select({ id: teams.id }).from(teams).where(inArray(teams.id, ids("team"))));
    if (ids("category").length) add(await tx.select({ id: serviceCategories.id }).from(serviceCategories).where(inArray(serviceCategories.id, ids("category"))));
    if (ids("client").length) add(await tx.select({ id: clientOrgs.id }).from(clientOrgs).where(inArray(clientOrgs.id, ids("client"))));
    if (ids("endpoint").length) add(await tx.select({ id: webhookEndpoints.id }).from(webhookEndpoints).where(and(inArray(webhookEndpoints.id, ids("endpoint")), eq(webhookEndpoints.enabled, true))));
    if (ids("process").length) add(await tx.select({ id: flows.id }).from(flows).where(and(inArray(flows.id, ids("process")), eq(flows.kind, "process"), eq(flows.status, "active"), isNull(flows.formId))));
    if (ids("registry").length) add(await tx.select({ id: forms.id }).from(forms).innerJoin(formVersions, eq(formVersions.id, forms.activeVersionId))
      .where(and(inArray(forms.id, ids("registry")), eq(forms.status, "active"), sql`${formVersions.spec}->>'keepRecords' = 'true'`)));
    if (ids("member").length) add(await tx.select({ id: memberships.identityId }).from(memberships)
      .where(and(sql`${memberships.tenantId} = app_tenant_id()`, inArray(memberships.identityId, ids("member")), isNull(memberships.deactivatedAt), ne(memberships.role, "requester"))));
    return refs.filter((x) => !found.has(x.id)).map((x) => ({ code: "unknown_reference", nodeId: x.nodeId, detail: x.kind }));
  }

  /** O que um processo no ar pede no início, os dados que ele reúne e como pode terminar: é com isso que outro processo o chama. */
  contract(ctx: TenantCtx, id: string) {
    return this.on(ctx, async (tx) => { const c = await this.contractOf(tx, id); if (!c) throw notFound("flow"); return c; });
  }
  private async contractOf(tx: Tx, id: string) {
    const [f] = await tx.select({ id: flows.id, name: flows.name, versionId: flows.activeVersionId }).from(flows).where(and(eq(flows.id, id), eq(flows.kind, "process"), eq(flows.status, "active"), isNull(flows.formId))).limit(1);
    if (!f) return null;
    const model = await this.runtime.model(tx, f.versionId!);
    return { id: f.id, name: f.name, start: formOf(model.nodes[model.startId]), fields: processFields(model), ends: Object.values(model.nodes).filter((n) => n.type === "endEvent").map((n) => ({ id: n.id, name: n.name ?? null })) };
  }

  /** Processos que iniciam este, no rascunho ou no ar. */
  private callers(tx: Tx, id: string) {
    const like = `%${id}%`;
    return tx.select({ id: flows.id, name: flows.name }).from(flows).innerJoin(flowVersions, eq(flowVersions.id, flows.activeVersionId))
      .where(and(ne(flows.status, "archived"), ne(flows.id, id), sql`${flowVersions.xml} LIKE ${like}`)).orderBy(asc(flows.name)).limit(100);
  }

  /** Publica o rascunho como nova versão e liga o fluxo. O que já está rodando termina na versão em que começou. */
  publish(ctx: TenantCtx, id: string, rev: number) {
    return this.on(ctx, async (tx) => {
      return this.release(tx, ctx, await this.locked(tx, id, rev));
    });
  }

  private async release(tx: Tx, ctx: TenantCtx, f: typeof flows.$inferSelect) {
    const id = f.id;
    const { issues, trigger } = await this.inspect(tx, f.draftXml, f.kind, id);
    if (issues.length || !trigger) throw new UnprocessableEntityException({ code: "flow_invalid", issues });
    const [{ n }] = await tx.select({ n: sql<number>`coalesce(max(${flowVersions.version}), 0)::int + 1` }).from(flowVersions).where(eq(flowVersions.flowId, id)) as [{ n: number }];
    const [v] = await tx.insert(flowVersions).values({ tenantId: ctx.tenantId, flowId: id, version: n, xml: f.draftXml, triggerType: trigger.type, triggerConfig: trigger.config, publishedBy: ctx.identityId }).returning({ id: flowVersions.id });
    const [row] = await tx.update(flows).set({ status: "active", activeVersionId: v!.id, triggerType: trigger.type, triggerConfig: trigger.config, rev: f.rev + 1, updatedBy: ctx.identityId })
      .where(eq(flows.id, id)).returning({ id: flows.id, status: flows.status, rev: flows.rev });
    await this.log(tx, ctx, "flow.published", "flow", id, { name: f.name, version: n, trigger: trigger.type });
    return { ...row!, version: n };
  }

  /** O processo de aprovação de um formulário: cria, publica o que mudou ou aposenta (`source` nulo). */
  async syncManaged(tx: Tx, ctx: TenantCtx, form: { id: string; name: string; description: string | null }, source: string | null) {
    const [old] = await tx.select().from(flows).where(eq(flows.formId, form.id)).limit(1).for("update");
    if (!source) {
      if (old && old.status !== "archived") await tx.update(flows).set({ status: "archived", rev: old.rev + 1, updatedBy: ctx.identityId }).where(eq(flows.id, old.id));
      return;
    }
    const fields = { name: form.name, description: form.description, draftXml: source, updatedBy: ctx.identityId };
    const [f] = old ? await tx.update(flows).set(fields).where(eq(flows.id, old.id)).returning()
      : await tx.insert(flows).values({ ...fields, tenantId: ctx.tenantId, kind: "process", formId: form.id, createdBy: ctx.identityId }).returning();
    if (old?.activeVersionId && old.draftXml === source) await tx.update(flows).set({ status: "active", rev: old.rev + 1 }).where(eq(flows.id, old.id));
    else await this.release(tx, ctx, f!);
  }

  setStatus(ctx: TenantCtx, id: string, status: "active" | "paused" | "archived") {
    return this.on(ctx, async (tx) => {
      const f = await this.locked(tx, id);
      if (status !== "archived" && !f.activeVersionId) throw new ConflictException({ code: "flow_not_published" });
      const usedBy = status === "archived" ? await this.callers(tx, id) : [];
      if (usedBy.length) throw new ConflictException({ code: "flow_in_use", usedBy });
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
      if (f.kind === "process") throw new ConflictException({ code: "form_only" });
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

  // ---------- Processo: iniciar por formulário ----------
  async startable(tx: Tx, id: string) {
    const [f] = await tx.select().from(flows).where(eq(flows.id, id)).limit(1);
    if (!f || f.status === "archived" || f.kind !== "process") throw notFound("flow");
    if (f.status !== "active") throw new ConflictException({ code: "flow_not_active" });
    const model = await this.runtime.model(tx, f.activeVersionId!);
    return { f, start: model.nodes[model.startId]! };
  }

  startForm(ctx: TenantCtx, id: string) {
    return this.on(ctx, async (tx) => {
      const { f, start } = await this.startable(tx, id);
      return { id: f.id, name: f.name, description: f.description, form: formOf(start), currency: await this.currency(tx, ctx) };
    });
  }

  start(ctx: TenantCtx, id: string, input: Record<string, unknown>) { return this.on(ctx, (tx) => this.startIn(tx, ctx, id, input)); }

  /** `from`: quem pediu, quando não é da equipe. `record`: registro que o caso propõe mudar; `check` roda com os dados conferidos, antes de abrir o caso. */
  async startIn(tx: Tx, ctx: TenantCtx, id: string, input: Record<string, unknown>, o: { from?: Requester; record?: { id: string; data: Record<string, unknown> }; check?: (data: Record<string, unknown>) => Promise<unknown> } = {}) {
    const { f, start } = await this.startable(tx, id);
    const form = formOf(start);
    const { data, files } = await this.readForm(tx, ctx, form, input, { recordId: o.record?.id, keep: o.record?.data, flowId: f.id });
    await o.check?.(data);
    const [me] = o.from ? [{ name: o.from.name, email: o.from.email, company: o.from.company ?? null }] : await tx.select({ id: identities.id, name: identities.name }).from(identities).where(eq(identities.id, ctx.identityId)).limit(1);
    const vars: Variables = { event: { type: "form.submitted", origin: o.from?.origin ?? "team" }, starter: me, ...mergeForm({}, form, data) };
    const title = render(String(start.config?.title ?? ""), vars).trim().slice(0, 300) || f.name;
    const instanceId = (await this.runtime.start(tx, ctx.tenantId, f, f.activeVersionId!, { title, triggerType: "form.submitted", startedBy: ctx.identityId || undefined, ip: ctx.ip, vars, recordId: o.record?.id, from: o.from }));
    if (!instanceId) throw new ConflictException({ code: "change_pending" });
    await this.keepFiles(tx, files, instanceId);
    const [i] = await tx.select({ number: flowInstances.number }).from(flowInstances).where(eq(flowInstances.id, instanceId)).limit(1);
    return { instanceId, number: i!.number, title };
  }

  /** Confere o preenchimento e troca pessoa, empresa e arquivo pelo registro com nome: o caso guarda o nome da época. */
  async readForm(tx: Tx, ctx: TenantCtx, form: FormField[], input: Record<string, unknown>,
    o: { required?: boolean; /** Processo do formulário: sem conta, só vale arquivo enviado nele. */ flowId?: string; instanceId?: string; recordId?: string | null; /** Valores atuais: quem saiu da equipe continua valendo onde já estava. */ keep?: Record<string, unknown> } = {}) {
    const { data, errors } = validateForm(form, input, { required: o.required });
    const pick = (type: "person" | "client" | "record") => form.filter((x) => x.type === type && data[x.key]);
    const names = new Map<string, string>();
    const people = pick("person").map((x) => data[x.key] as string);
    const orgs = pick("client").map((x) => data[x.key] as string);
    if (people.length) for (const p of await tx.select({ id: identities.id, name: identities.name }).from(memberships).innerJoin(identities, eq(identities.id, memberships.identityId))
      .where(and(sql`${memberships.tenantId} = app_tenant_id()`, inArray(memberships.identityId, people), isNull(memberships.deactivatedAt), ne(memberships.role, "requester")))) names.set(p.id, p.name);
    if (orgs.length) for (const c of await tx.select({ id: clientOrgs.id, name: clientOrgs.name }).from(clientOrgs).where(inArray(clientOrgs.id, orgs))) names.set(c.id, c.name);
    const picked = pick("record");
    if (picked.length) {
      const rows = new Map((await tx.select({ id: formRecords.id, title: formRecords.title, formId: formRecords.formId }).from(formRecords).where(inArray(formRecords.id, picked.map((x) => data[x.key] as string)))).map((r) => [r.id, r]));
      for (const x of picked) { const r = rows.get(data[x.key] as string); if (r && x.type === "record" && r.formId === x.formId) names.set(`${x.key}:${r.id}`, r.title); }
    }
    const out: Record<string, unknown> = { ...data };
    const missing: FieldError[] = [];
    for (const x of [...pick("person"), ...pick("client"), ...picked]) {
      const ref = data[x.key] as string;
      const before = o.keep?.[x.key] as { id: string; name: string } | null | undefined;
      const name = names.get(x.type === "record" ? `${x.key}:${ref}` : ref) ?? (before?.id === ref ? before.name : undefined);
      if (name !== undefined) out[x.key] = { id: ref, name }; else missing.push({ field: x.key, code: "invalid" });
    }
    // Só entra arquivo que esta pessoa acabou de enviar ou que já é deste caso.
    const wanted = form.filter((x) => x.type === "file").map((x) => [x.key, (data[x.key] ?? []) as string[]] as const);
    const files = wanted.flatMap(([, ids]) => ids);
    const fresh = and(isNull(flowFiles.instanceId), isNull(flowFiles.recordId), ctx.identityId ? eq(flowFiles.uploadedBy, ctx.identityId) : and(isNull(flowFiles.uploadedBy), o.flowId ? eq(flowFiles.flowId, o.flowId) : sql`false`));
    const known = new Map((files.length ? await tx.select({ id: flowFiles.id, name: flowFiles.fileName, size: flowFiles.sizeBytes }).from(flowFiles)
      .where(and(inArray(flowFiles.id, files), or(fresh, o.instanceId ? eq(flowFiles.instanceId, o.instanceId) : undefined, o.recordId ? eq(flowFiles.recordId, o.recordId) : undefined))) : []).map((x) => [x.id, x]));
    for (const [key, ids] of wanted) if (ids.every((x) => known.has(x))) out[key] = ids.map((x) => known.get(x)); else missing.push({ field: key, code: "invalid" });
    if (errors.length || missing.length) throw new UnprocessableEntityException({ code: "form_invalid", errors: [...errors, ...missing].slice(0, 100) });
    return { data: out, files };
  }

  private async keepFiles(tx: Tx, ids: string[], instanceId: string) {
    if (ids.length) await tx.update(flowFiles).set({ instanceId }).where(and(inArray(flowFiles.id, ids), isNull(flowFiles.instanceId)));
  }

  // ---------- Arquivos ----------
  /** Sobe antes de enviar o formulário. Quem não usa em um dia perde o arquivo (flow_files_purge). */
  async upload(ctx: TenantCtx, name: string, contentType: string, body: Buffer) {
    if (!body.length) throw new BadRequestException({ code: "empty_file" });
    const id = randomUUID();
    const storageKey = `${ctx.tenantId}/flow/${id}`;
    try {
      return await this.on(ctx, async (tx) => {
        const sha256 = await this.store.put(storageKey, body);
        const [row] = await tx.insert(flowFiles).values({ id, tenantId: ctx.tenantId, fileName: name, contentType, sizeBytes: body.length, storageKey, sha256, uploadedBy: ctx.identityId })
          .returning({ id: flowFiles.id, name: flowFiles.fileName, size: flowFiles.sizeBytes });
        await this.log(tx, ctx, "flow.file_uploaded", "flow_file", id, { name, size: body.length });
        return row!;
      });
    } catch (e) { await this.store.remove(storageKey); throw e; }
  }

  /** Quem vê o caso baixa os arquivos dele; o que ainda não entrou em nenhum, só quem enviou. */
  download(ctx: TenantCtx, id: string) {
    return this.on(ctx, async (tx) => {
      const [f] = await tx.select({ name: flowFiles.fileName, key: flowFiles.storageKey }).from(flowFiles).leftJoin(flowInstances, eq(flowInstances.id, flowFiles.instanceId)).leftJoin(flows, eq(flows.id, flowInstances.flowId))
        .leftJoin(formRecords, eq(formRecords.id, flowFiles.recordId)).where(and(eq(flowFiles.id, id), or(and(isNull(flowFiles.instanceId), isNull(flowFiles.recordId), eq(flowFiles.uploadedBy, ctx.identityId)), and(sql`${flowFiles.instanceId} IS NOT NULL`, this.visible(ctx)), and(sql`${flowFiles.recordId} IS NOT NULL`, canSeeRecord(ctx))))).limit(1);
      if (!f) throw notFound("flow_file");
      return { fileName: f.name, data: await this.store.get(f.key) };
    });
  }

  // ---------- Execuções ----------
  instances(ctx: TenantCtx, f: InstancesFilter) {
    return this.on(ctx, async (tx) => {
      const w: (SQL | undefined)[] = [this.visible(ctx)];
      if (f.kind) w.push(eq(flows.kind, f.kind));
      if (f.flowId) w.push(eq(flowInstances.flowId, f.flowId));
      if (f.ticketId) w.push(eq(flowInstances.ticketId, f.ticketId));
      if (f.status) w.push(eq(flowInstances.status, f.status));
      if (f.late) w.push(sql`EXISTS (SELECT 1 FROM flow_jobs j WHERE j.tenant_id = ${flowInstances.tenantId} AND j.instance_id = ${flowInstances.id} AND j.kind = 'task' AND j.status = 'waiting' AND j.due_at < now())`);
      if (f.q) {
        const number = /^#?(\d{1,9})$/.exec(f.q)?.[1];
        const like = `%${f.q.replace(/[\\%_]/g, "\\$&")}%`;
        w.push(or(number ? eq(flowInstances.number, Number(number)) : undefined, ilike(flowInstances.title, like), ilike(identities.name, like), ilike(flowInstances.requesterName, like), ilike(flowInstances.requesterCompany, like)));
      }
      if (f.before) w.push(lt(flowInstances.id, f.before));
      const items = await tx.select({
        id: flowInstances.id, kind: flows.kind, number: flowInstances.number, title: flowInstances.title, startedBy: sql<string | null>`coalesce(${flowInstances.requesterName}, ${identities.name})`, origin: flowInstances.origin, requesterCompany: flowInstances.requesterCompany, flowId: flowInstances.flowId, flowName: flows.name, version: flowVersions.version, status: flowInstances.status, triggerType: flowInstances.triggerType,
        ticketId: flowInstances.ticketId, ticketNumber: tickets.number, ticketSubject: tickets.subject, error: flowInstances.error, startedAt: flowInstances.startedAt, finishedAt: flowInstances.finishedAt,
        waitingOn: sql<{ name: string | null; kind: string; nodeId: string; since: string; dueAt: string | null; owner: string | null; role: Role | null; external: boolean; child: number | null }[] | null>`(SELECT jsonb_agg(jsonb_build_object('name', j.node_name, 'kind', j.kind, 'nodeId', j.node_id,
            'since', j.created_at, 'dueAt', j.due_at, 'owner', coalesce(p.name, g.name), 'role', j.assignee_role, 'external', j.external,
            'child', (SELECT c.number FROM flow_instances c WHERE c.tenant_id = j.tenant_id AND c.parent_job_id = j.id ORDER BY c.id DESC LIMIT 1)) ORDER BY j.id)
          FROM flow_jobs j LEFT JOIN identities p ON p.id = j.assignee_id LEFT JOIN teams g ON g.tenant_id = j.tenant_id AND g.id = j.assignee_team_id
          WHERE j.tenant_id = flow_instances.tenant_id AND j.instance_id = flow_instances.id AND j.status IN ('queued', 'running', 'waiting', 'failed'))`,
      }).from(flowInstances).innerJoin(flows, eq(flows.id, flowInstances.flowId)).innerJoin(flowVersions, eq(flowVersions.id, flowInstances.versionId))
        .leftJoin(tickets, eq(tickets.id, flowInstances.ticketId)).leftJoin(identities, eq(identities.id, flowInstances.startedBy)).where(and(...w)).orderBy(desc(flowInstances.id)).limit(f.limit);
      return { items, nextBefore: items.length === f.limit ? items.at(-1)!.id : null };
    });
  }

  instance(ctx: TenantCtx, id: string) {
    return this.on(ctx, async (tx) => {
      const starter = alias(identities, "starter");
      const [i] = await tx.select({
        id: flowInstances.id, kind: flows.kind, number: flowInstances.number, title: flowInstances.title, versionId: flowInstances.versionId, flowId: flowInstances.flowId, flowName: flows.name, version: flowVersions.version, xml: flowVersions.xml, status: flowInstances.status, triggerType: flowInstances.triggerType,
        ticketId: flowInstances.ticketId, ticketNumber: tickets.number, ticketSubject: tickets.subject, startedBy: sql<string | null>`coalesce(${flowInstances.requesterName}, ${starter.name})`, origin: flowInstances.origin, requesterEmail: flowInstances.requesterEmail, requesterCompany: flowInstances.requesterCompany, error: flowInstances.error, startedAt: flowInstances.startedAt,
        finishedAt: flowInstances.finishedAt, state: flowInstances.state, recordId: flowInstances.recordId, parentJobId: flowInstances.parentJobId,
      }).from(flowInstances).innerJoin(flows, eq(flows.id, flowInstances.flowId)).innerJoin(flowVersions, eq(flowVersions.id, flowInstances.versionId))
        .leftJoin(tickets, eq(tickets.id, flowInstances.ticketId)).leftJoin(starter, eq(starter.id, flowInstances.startedBy)).where(and(eq(flowInstances.id, id), this.visible(ctx))).limit(1);
      if (!i) throw notFound("flow_instance");
      const steps = await tx.select({ id: flowSteps.id, nodeId: flowSteps.nodeId, nodeName: flowSteps.nodeName, nodeType: flowSteps.nodeType, event: flowSteps.event, detail: flowSteps.detail, actorName: identities.name, createdAt: flowSteps.createdAt })
        .from(flowSteps).leftJoin(identities, eq(identities.id, flowSteps.actorId)).where(eq(flowSteps.instanceId, id)).orderBy(asc(flowSteps.seq)).limit(2000);
      const jobs = await tx.select({ id: flowJobs.id, nodeId: flowJobs.nodeId, nodeName: flowJobs.nodeName, kind: flowJobs.kind, taskType: flowJobs.taskType, status: flowJobs.status, attempts: flowJobs.attempts,
        runAfter: flowJobs.runAfter, dueAt: flowJobs.dueAt, overdueAt: flowJobs.overdueAt, assigneeRole: flowJobs.assigneeRole, external: flowJobs.external, assigneeName: sql<string | null>`coalesce(${identities.name}, ${teams.name})`, messageName: flowJobs.messageName, approvalId: flowJobs.approvalId, error: flowJobs.error, createdAt: flowJobs.createdAt })
        .from(flowJobs).leftJoin(identities, eq(identities.id, flowJobs.assigneeId)).leftJoin(teams, eq(teams.id, flowJobs.assigneeTeamId)).where(and(eq(flowJobs.instanceId, id), inArray(flowJobs.status, ["queued", "running", "waiting", "failed"]))).orderBy(asc(flowJobs.id));
      const { state, versionId, parentJobId, ...rest } = i;
      // Caso de origem e subprocessos: só os que esta pessoa também pode abrir.
      const link = { id: flowInstances.id, number: flowInstances.number, title: flowInstances.title, flowName: flows.name, status: flowInstances.status, startedAt: flowInstances.startedAt, finishedAt: flowInstances.finishedAt };
      const children = await tx.select({ ...link, jobId: flowInstances.parentJobId }).from(flowInstances).innerJoin(flows, eq(flows.id, flowInstances.flowId)).where(and(sql`${flowInstances.parentJobId} IN (SELECT k.id FROM flow_jobs k WHERE k.tenant_id = ${flowInstances.tenantId} AND k.instance_id = ${id})`, this.visible(ctx))).orderBy(asc(flowInstances.id)).limit(200);
      const [parent] = parentJobId ? await tx.select(link).from(flowInstances).innerJoin(flows, eq(flows.id, flowInstances.flowId)).where(and(sql`${flowInstances.id} = (SELECT k.instance_id FROM flow_jobs k WHERE k.tenant_id = ${flowInstances.tenantId} AND k.id = ${parentJobId})`, this.visible(ctx))).limit(1) : [];
      const vars = (state as InstanceState).variables;
      return { ...rest, steps, jobs, trail: trailOf(await this.runtime.model(tx, versionId), steps.filter((s) => s.event === "entered").map((s) => ({ nodeId: s.nodeId, via: (s.detail as { via?: string }).via })), jobs.map((j) => j.nodeId)), parent: parent ?? null, children, event: vars.event ?? null, record: await this.recordOf(tx, i, vars), ...(await this.collected(tx, ctx, versionId, vars)) };
    });
  }

  async currency(tx: Tx, ctx: TenantCtx) { return (await tx.select({ c: tenants.currency }).from(tenants).where(eq(tenants.id, ctx.tenantId)).limit(1))[0]!.c; }

  /** Registro que o caso criou ou propõe mudar; em andamento, com o que muda em relação ao que vale hoje. */
  private async recordOf(tx: Tx, i: { id: string; recordId: string | null; status: string }, vars: Variables) {
    const [r] = await tx.select({ id: formRecords.id, formId: formRecords.formId, number: formRecords.number, title: formRecords.title, data: formRecords.data }).from(formRecords)
      .where(i.recordId ? eq(formRecords.id, i.recordId) : eq(formRecords.instanceId, i.id)).limit(1);
    if (!r) return null;
    const { data, ...record } = r;
    return { ...record, change: !!i.recordId, changes: i.recordId && ["running", "failed"].includes(i.status) ? recordChanges(data, (vars.data ?? {}) as Record<string, unknown>) : null };
  }

  /** Dados do caso com a definição dos campos já preenchidos, na ordem do processo. */
  private async collected(tx: Tx, ctx: TenantCtx, versionId: string, vars: Variables) {
    const data = (vars.data ?? {}) as Record<string, unknown>;
    return { data, currency: await this.currency(tx, ctx), totals: vars.totals ?? {}, fields: processFields(await this.runtime.model(tx, versionId)).filter((f) => Object.hasOwn(data, f.key)) };
  }

  private async lockInstance(tx: Tx, id: string) {
    const [i] = await tx.select().from(flowInstances).where(eq(flowInstances.id, id)).limit(1).for("update");
    if (!i) throw notFound("flow_instance");
    return i;
  }

  cancel(ctx: TenantCtx, id: string) {
    return this.on(ctx, async (tx) => {
      // Mesma ordem de travas de quem decide a aprovação (aprovação, depois trabalho): sem deadlock entre os dois.
      // O caso e os subprocessos ainda abertos dele, do mais interno para fora: a ordem em que um caso termina e avisa o de cima.
      const tree = (await tx.execute(sql`WITH RECURSIVE t AS (SELECT i.id, 0 AS level FROM flow_instances i WHERE i.id = ${id}
        UNION ALL SELECT c.id, t.level + 1 FROM t JOIN flow_jobs j ON j.instance_id = t.id AND j.kind = 'call' JOIN flow_instances c ON c.tenant_id = j.tenant_id AND c.parent_job_id = j.id AND c.status IN ('running', 'failed'))
        SELECT id FROM t ORDER BY level DESC, id`) as unknown as { id: string }[]).map((x) => x.id);
      if (!tree.length) throw notFound("flow_instance");
      const pending = await tx.select({ id: flowJobs.approvalId }).from(flowJobs).where(and(inArray(flowJobs.instanceId, tree), eq(flowJobs.kind, "approval"), eq(flowJobs.status, "waiting")));
      const ids = pending.map((p) => p.id).filter((x): x is string => !!x);
      if (ids.length) await tx.update(aiApprovals).set({ status: "expired", decidedAt: new Date() }).where(and(inArray(aiApprovals.id, ids), eq(aiApprovals.status, "pending")));
      for (const one of tree) {
        const i = await this.lockInstance(tx, one);
        if (i.status !== "running" && i.status !== "failed") { if (one === id) throw new ConflictException({ code: "not_running", status: i.status }); continue; }
        await tx.update(flowJobs).set({ status: "cancelled", finishedAt: new Date(), runAfter: null }).where(and(eq(flowJobs.instanceId, one), inArray(flowJobs.status, ["queued", "running", "waiting", "failed"])));
        await tx.update(flowInstances).set({ status: "cancelled", finishedAt: new Date() }).where(eq(flowInstances.id, one));
        await tx.insert(flowSteps).values({ tenantId: ctx.tenantId, instanceId: one, event: "cancelled", actorId: ctx.identityId });
        await this.log(tx, ctx, "flow.cancelled", i.ticketId ? "ticket" : "flow", i.ticketId ?? i.flowId, { flowId: i.flowId, instanceId: one, ...(one === id ? {} : { with: id }) });
        // Só o subprocesso foi cancelado: a etapa que esperava por ele para, e a gestão decide se retoma ou cancela o resto.
        if (one === id && i.parentJobId) await tx.update(flowJobs).set({ status: "queued", runAfter: new Date(), attempts: 0, output: { cancelled: true } })
          .where(and(eq(flowJobs.id, i.parentJobId), eq(flowJobs.kind, "call"), eq(flowJobs.status, "waiting")));
      }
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
      const jobs = await tx.update(flowJobs).set({ status: "queued", attempts: 0, error: null, output: sql`CASE WHEN ${flowJobs.output} ? 'cancelled' THEN NULL ELSE ${flowJobs.output} END`, runAfter: new Date() }).where(and(eq(flowJobs.instanceId, id), eq(flowJobs.status, "failed"))).returning({ nodeId: flowJobs.nodeId, nodeName: flowJobs.nodeName });
      await tx.insert(flowSteps).values(jobs.map((j) => ({ tenantId: ctx.tenantId, instanceId: id, ...j, nodeType: "serviceTask", event: "retried" as const, actorId: ctx.identityId })));
      await this.log(tx, ctx, "flow.retried", i.ticketId ? "ticket" : "flow", i.ticketId ?? i.flowId, { flowId: i.flowId, instanceId: id });
      return { id, status: "running" as const };
    });
  }

  // ---------- Tarefas de pessoa ----------
  private mine(ctx: TenantCtx) {
    // Gestão também responde pelas tarefas de coordenação: em equipe pequena o papel pode não ter ninguém.
    const roles = MANAGERS.includes(ctx.role) ? (["admin", "manager", "coordinator"] as const) : [ctx.role];
    return or(eq(flowJobs.assigneeId, ctx.identityId), and(isNull(flowJobs.assigneeId), inArray(flowJobs.assigneeRole, [...roles])),
      sql`EXISTS (SELECT 1 FROM team_members tm WHERE tm.tenant_id = ${flowJobs.tenantId} AND tm.team_id = ${flowJobs.assigneeTeamId} AND tm.identity_id = ${ctx.identityId})`,
      // Pessoa ou equipe apagada do cadastro: alguém precisa ver.
      MANAGERS.includes(ctx.role) ? and(isNull(flowJobs.assigneeId), isNull(flowJobs.assigneeRole), isNull(flowJobs.assigneeTeamId), eq(flowJobs.external, false)) : undefined)!;
  }

  tasks(ctx: TenantCtx, f: TasksFilter) { return this.on(ctx, (tx) => this.taskRows(tx, ctx, f)); }

  /** Uma tarefa com o formulário dela e o que o caso já tem. */
  task(ctx: TenantCtx, id: string) {
    return this.on(ctx, async (tx) => {
      const [t] = await this.taskRows(tx, ctx, { scope: "all", id });
      if (!t) throw notFound("flow_task");
      const [i] = await tx.select({ id: flowInstances.id, status: flowInstances.status, recordId: flowInstances.recordId, versionId: flowInstances.versionId, state: flowInstances.state, startedAt: flowInstances.startedAt, startedBy: sql<string | null>`coalesce(${flowInstances.requesterName}, ${identities.name})` }).from(flowInstances)
        .leftJoin(identities, eq(identities.id, flowInstances.startedBy)).where(eq(flowInstances.id, t.instanceId)).limit(1);
      const model = await this.runtime.model(tx, i!.versionId);
      const node = model.nodes[t.nodeId]!;
      const [drawing] = await tx.select({ xml: flowVersions.xml }).from(flowVersions).where(eq(flowVersions.id, i!.versionId)).limit(1);
      const entered = await tx.select({ nodeId: flowSteps.nodeId, via: sql<string | null>`${flowSteps.detail}->>'via'` }).from(flowSteps).where(and(eq(flowSteps.instanceId, t.instanceId), eq(flowSteps.event, "entered"))).orderBy(asc(flowSteps.seq)).limit(2000);
      const open = await tx.select({ nodeId: flowJobs.nodeId }).from(flowJobs).where(and(eq(flowJobs.instanceId, t.instanceId), inArray(flowJobs.status, ["queued", "running", "waiting", "failed"])));
      // Recados de quem decidiu ou repassou: quem recebe a devolução precisa ler o motivo aqui.
      const notes = await tx.select({ id: flowSteps.id, task: flowSteps.nodeName, answer: sql<string | null>`${flowSteps.detail}->>'label'`, comment: sql<string>`${flowSteps.detail}->>'comment'`, by: identities.name, at: flowSteps.createdAt }).from(flowSteps)
        .leftJoin(identities, eq(identities.id, flowSteps.actorId))
        .where(and(eq(flowSteps.instanceId, t.instanceId), eq(flowSteps.nodeType, "userTask"), sql`${flowSteps.detail}->>'comment' <> ''`)).orderBy(desc(flowSteps.createdAt)).limit(5);
      return { ...t, xml: drawing!.xml, trail: trailOf(model, entered, open.map((j) => j.nodeId)), notes, record: await this.recordOf(tx, i!, (i!.state as InstanceState).variables), form: formOf(node), shared: t.origin !== "team" && !!node.config?.shared, startedAt: i!.startedAt, startedBy: i!.startedBy, ...(await this.collected(tx, ctx, i!.versionId, (i!.state as InstanceState).variables)) };
    });
  }

  private async taskRows(tx: Tx, ctx: TenantCtx, f: TasksFilter & { id?: string }) {
    const w = f.id ? eq(flowJobs.id, f.id) : f.instanceId ? eq(flowJobs.instanceId, f.instanceId) : undefined;
    const mine = this.mine(ctx);
    const done = f.scope === "done";
    const rows = await tx.select({ id: flowJobs.id, nodeId: flowJobs.nodeId, instanceId: flowJobs.instanceId, kind: flows.kind, caseNumber: flowInstances.number, caseTitle: flowInstances.title,
      versionId: flowInstances.versionId, flowId: flowInstances.flowId, flowName: flows.name, name: flowJobs.nodeName, instructions: flowJobs.instructions, outcomes: flowJobs.outcomes,
      assigneeId: flowJobs.assigneeId, assigneeTeamId: flowJobs.assigneeTeamId, assigneeName: sql<string | null>`coalesce(${identities.name}, ${teams.name})`, assigneeRole: flowJobs.assigneeRole, external: flowJobs.external, origin: flowInstances.origin,
      mine: sql<boolean>`${mine}`, startedById: flowInstances.startedBy, output: flowJobs.output, finishedAt: flowJobs.finishedAt, dueAt: flowJobs.dueAt, overdueAt: flowJobs.overdueAt, createdAt: flowJobs.createdAt,
      ticketId: flowJobs.ticketId, ticketNumber: tickets.number, ticketSubject: tickets.subject })
      .from(flowJobs).innerJoin(flowInstances, eq(flowInstances.id, flowJobs.instanceId)).innerJoin(flows, eq(flows.id, flowInstances.flowId))
      .leftJoin(tickets, eq(tickets.id, flowJobs.ticketId)).leftJoin(identities, eq(identities.id, flowJobs.assigneeId)).leftJoin(teams, eq(teams.id, flowJobs.assigneeTeamId))
      .where(and(eq(flowJobs.kind, "task"), ...(done ? [eq(flowJobs.status, "done"), eq(flowJobs.completedBy, ctx.identityId)] : [eq(flowJobs.status, "waiting"), eq(flowInstances.status, "running")]), this.visible(ctx), w, f.ticketId ? eq(flowJobs.ticketId, f.ticketId) : undefined, f.scope === "mine" ? mine : undefined))
      .orderBy(...(done ? [desc(flowJobs.finishedAt)] : [sql`${flowJobs.dueAt} ASC NULLS LAST`, asc(flowJobs.createdAt)])).limit(done ? 100 : 200);
    const out = [];
    // A lista só diz se há formulário; os campos vêm ao abrir a tarefa.
    for (const { versionId, mine: isMine, startedById, output, ...r } of rows) {
      const node = (await this.runtime.model(tx, versionId)).nodes[r.nodeId];
      const c = node?.config as TaskConfig | undefined;
      const own = !!c?.notStarter && startedById === ctx.identityId;
      out.push({ ...r, hasForm: formOf(node).length > 0, answer: (output?.label as string | undefined) ?? null, ownRequest: own, canComplete: !done && !own && (isMine || MANAGERS.includes(ctx.role)),
        canReassign: !done && (isMine || DISTRIBUTES.includes(ctx.role)) });
    }
    return out;
  }

  /** Passa a tarefa para outra pessoa, equipe ou papel, ou assume ("me"). O prazo continua o mesmo. */
  reassign(ctx: TenantCtx, id: string, input: ReassignTask) {
    return this.on(ctx, async (tx) => {
      const [t] = await this.taskRows(tx, ctx, { scope: "all", id });
      if (!t) throw notFound("flow_task");
      if (!t.canReassign) throw new ForbiddenException({ code: "not_your_task" });
      const l = await this.runtime.lock(tx, id, ["waiting"]);
      if (!l) throw new ConflictException({ code: "already_done" });
      const model = await this.runtime.model(tx, l.inst.versionId);
      const spec = input.to === "me" ? ctx.identityId : input.to === "starter" ? l.inst.startedBy : input.to;
      // De volta a quem pediu de fora só a etapa que é dele: as outras podem ter campo ou instrução interna.
      const to = input.to === "starter" && l.inst.origin !== "team" ? (requesterNodes(model).some((n) => n.id === l.job.nodeId) ? REQUESTER_OWNER : null) : await this.runtime.resolveOwner(tx, ctx.tenantId, spec);
      if (!to) throw new BadRequestException({ code: "invalid_assignee" });
      const config = model.nodes[l.job.nodeId]!.config as unknown as TaskConfig;
      if (config.notStarter && to.assigneeId && to.assigneeId === l.inst.startedBy) throw new ConflictException({ code: "own_request" });
      await tx.update(flowJobs).set(to).where(eq(flowJobs.id, id));
      const [name] = to.assigneeId ? await tx.select({ n: identities.name }).from(identities).where(eq(identities.id, to.assigneeId)).limit(1)
        : to.assigneeTeamId ? await tx.select({ n: teams.name }).from(teams).where(eq(teams.id, to.assigneeTeamId)).limit(1) : [];
      const detail = { from: t.assigneeName, fromRole: t.assigneeRole, to: name?.n ?? null, toRole: to.assigneeRole, comment: input.comment ?? null };
      await tx.insert(flowSteps).values({ tenantId: ctx.tenantId, instanceId: l.inst.id, nodeId: l.job.nodeId, nodeName: l.job.nodeName, nodeType: "userTask", event: "reassigned", detail, actorId: ctx.identityId });
      await this.log(tx, ctx, "flow.task_reassigned", l.inst.ticketId ? "ticket" : "flow", l.inst.ticketId ?? l.flow.id, { flowId: l.flow.id, flowName: l.flow.name, instanceId: l.inst.id, task: l.job.nodeName, ...detail });
      if (!to.external && to.assigneeId !== ctx.identityId) await this.runtime.tellOwner(tx, ctx.tenantId, to, { kind: "flow.task", title: l.job.nodeName ?? l.flow.name, body: input.comment || l.inst.title, link: this.runtime.taskLink(l.inst, id),
        data: { caseNumber: l.inst.number ?? undefined, flowName: l.flow.name, ticketNumber: t.ticketNumber ?? undefined, jobId: id, dueAt: l.job.dueAt } });
      return { id, ...to };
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
      const node = (await this.runtime.model(tx, l.inst.versionId)).nodes[l.job.nodeId]!;
      if ((node.config as unknown as TaskConfig).notStarter && l.inst.startedBy === ctx.identityId) throw new ForbiddenException({ code: "own_request" });
      return this.finishTask(tx, ctx, l, input);
    });
  }

  /** Confere a resposta e avança. Quem chama já travou o caso e conferiu se a pessoa pode responder. `external`: respondeu quem pediu. */
  async finishTask(tx: Tx, ctx: TenantCtx, l: NonNullable<Awaited<ReturnType<FlowRuntime["lock"]>>>, input: CompleteTask, external = false) {
    const id = l.job.id;
    const node = (await this.runtime.model(tx, l.inst.versionId)).nodes[l.job.nodeId]!;
    const keys = l.job.outcomes?.map((o) => o.key);
    const outcome = input.outcome ?? (keys ? undefined : "done");
    if (!outcome || (keys ? !keys.includes(outcome) : outcome !== "done")) throw new BadRequestException({ code: "invalid_outcome", outcomes: keys ?? ["done"] });
    const form = formOf(node);
    if (!form.length && Object.keys(input.data).length) throw new UnprocessableEntityException({ code: "form_invalid", errors: Object.keys(input.data).map((field) => ({ field, code: "unknown" })) });
    const option = l.job.outcomes?.find((o) => o.key === outcome);
    if (option?.commentRequired && !input.comment) throw new UnprocessableEntityException({ code: "comment_required" });
    const filled = form.length ? await this.readForm(tx, ctx, form, input.data, { required: !option?.optionalForm, instanceId: l.inst.id, recordId: l.inst.recordId, flowId: l.flow.id, keep: ((l.inst.state as InstanceState).variables.data ?? {}) as Record<string, unknown> }) : null;
    if (filled) await this.keepFiles(tx, filled.files, l.inst.id);
    const raw = filled?.data;
    await this.runtime.complete(tx, l.inst, l.flow, l.job, { outcome, ...(option ? { label: option.label } : {}), comment: input.comment ?? null, by: ctx.identityId || null, ...(external ? { external } : {}) }, ctx.identityId || undefined,
      raw ? { raw, data: mergeForm((l.inst.state as InstanceState).variables, form, raw) } : undefined);
    await this.log(tx, ctx, "flow.task_completed", l.inst.ticketId ? "ticket" : "flow", l.inst.ticketId ?? l.flow.id,
      { flowId: l.flow.id, flowName: l.flow.name, instanceId: l.inst.id, task: l.job.nodeName, outcome, comment: input.comment, ...(external ? { origin: l.inst.origin } : {}) });
    return { id, outcome };
  }
}
