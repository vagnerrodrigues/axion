import { randomBytes, randomUUID } from "node:crypto";
import {
  BadRequestException, Body, ConflictException, Controller, Get, Header, Headers, HttpCode, HttpException, Injectable, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query, Req, Res, StreamableFile, UnprocessableEntityException,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { Request, Response } from "express";
import { z } from "zod";
import { checkExternal, formOf, publicXml, requesterNodes, sharedFields, trailOf, type FormField, type InstanceState } from "@axion/flow";
import {
  clientContacts, clientOrgs, flowAccess, flowFiles, flowInstances, flowJobs, flows, flowSteps, flowVersions, identities, teams, tenants, withContext, type Db, type Tx,
} from "@axion/db";
import { AuditService } from "../audit/audit.service.js";
import { hashToken } from "../auth/tokens.js";
import { mapDbError, notFound } from "../common/errors.js";
import { Ctx, Tenant, type TenantCtx } from "../common/tenant.guard.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { InjectDb } from "../db/db.module.js";
import { AttachmentStore, MAX_ATTACHMENT_BYTES } from "../desk/attachment-store.js";
import { ItsmBase } from "../itsm/itsm.base.js";
import { requireModule, tenantLimits, trialExpired } from "../platform/modules.js";
import { completeSchema, FlowService, startSchema, type CompleteTask } from "./flow.service.js";
import { FlowRuntime } from "./flow.runtime.js";

/** Freios do link público, por dia: pedidos em cada processo e espaço em disco de cada organização. */
const DAY_REQUESTS = 300;
const DAY_BYTES = 1024 ** 3;
const PUBLIC_FILE_BYTES = 10 * 1024 * 1024;

const show = z.boolean().default(false);
const accessSchema = z.object({ portal: z.boolean(), link: z.boolean(), showSteps: show, showMap: show, showPeople: show, showAnswers: show, message: z.string().trim().max(500).nullish() })
  // Mapa, pessoa e resposta trazem o nome da etapa junto.
  .transform((a) => ({ ...a, showSteps: a.showSteps || a.showMap || a.showPeople || a.showAnswers }));
const publicStartSchema = startSchema.extend({
  name: z.string().trim().min(2).max(160), email: z.email().max(320), company: z.string().trim().max(200).optional(),
  /** Campo escondido na página: só robô preenche. */
  website: z.literal("").optional(),
});
type Access = z.infer<typeof accessSchema>;
type PublicStart = z.infer<typeof publicStartSchema>;
type Instance = typeof flowInstances.$inferSelect;
interface CaseEvent {
  kind: "received" | "answered" | "step" | "message" | "finished" | "cancelled"; name?: string | null; title?: string; body?: string | null; at: Date;
  by?: string; answer?: string; fields?: FormField[]; data?: Record<string, unknown>;
}
type Answer = Pick<CompleteTask, "outcome" | "comment" | "data">;

const tooMany = (code: string) => new HttpException({ code }, 429);
const newKey = (bytes: number) => randomBytes(bytes).toString("base64url");
const byKey = (fields: FormField[]) => [...new Map(fields.filter((f) => f.type !== "info").map((f) => [f.key, f])).values()];

/**
 * Processo visto por quem é de fora da equipe: inicia pelo portal ou por um link público, acompanha e responde o que
 * voltou para ele. Sai daqui o que a própria pessoa preencheu, os avisos endereçados a ela e o que a organização liga em
 * cada processo: nome das etapas, mapa, quem cuida e o que foi respondido. Campos e comentário, só das etapas marcadas no
 * desenho. E-mail da equipe, instruções, condições, repasses, falhas e dados das outras etapas nunca saem.
 */
@Injectable()
export class ExternalService extends ItsmBase {
  constructor(@InjectDb() db: Db, audit: AuditService, private readonly flow: FlowService, private readonly runtime: FlowRuntime, private readonly store: AttachmentStore) { super(db, audit); }

  private on<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>) {
    return this.tx(ctx, async (tx) => { await requireModule(tx, ctx.tenantId, "flow"); return fn(tx); });
  }

  // ---------- Equipe: abrir o processo para fora ----------
  access(ctx: TenantCtx, flowId: string) {
    return this.on(ctx, async (tx) => {
      const f = await this.process(tx, flowId);
      const [a] = await tx.select().from(flowAccess).where(eq(flowAccess.flowId, flowId)).limit(1);
      const model = f.activeVersionId ? await this.runtime.model(tx, f.activeVersionId) : null;
      return {
        portal: a?.portal ?? false, link: a?.link ?? false, linkKey: a?.link ? a.linkKey : null, showSteps: a?.showSteps ?? false, showMap: a?.showMap ?? false, showPeople: a?.showPeople ?? false, showAnswers: a?.showAnswers ?? false, message: a?.message ?? null,
        active: f.status === "active", issues: model ? checkExternal(model) : [],
        // Etapas marcadas para o cliente ler, na versão no ar.
        shared: model ? Object.values(model.nodes).filter((n) => n.config?.shared).map((n) => n.name ?? n.id) : [],
      };
    });
  }

  private async process(tx: Tx, id: string, lock = false) {
    const q = tx.select({ id: flows.id, name: flows.name, status: flows.status, activeVersionId: flows.activeVersionId }).from(flows).where(and(eq(flows.id, id), eq(flows.kind, "process"))).limit(1);
    const [f] = await (lock ? q.for("update") : q); // travado: publicar e abrir para fora não se cruzam
    if (!f || f.status === "archived") throw notFound("flow");
    return f;
  }

  async saveAccess(ctx: TenantCtx, flowId: string, input: Access) {
    await this.on(ctx, async (tx) => {
      const f = await this.process(tx, flowId, true);
      if (input.portal || input.link) {
        if (!f.activeVersionId) throw new ConflictException({ code: "flow_not_published" });
        const issues = checkExternal(await this.runtime.model(tx, f.activeVersionId));
        if (issues.length) throw new UnprocessableEntityException({ code: "flow_invalid", issues });
      }
      const { message, ...options } = input;
      const v = { ...options, message: message || null, updatedBy: ctx.identityId, updatedAt: new Date() };
      await tx.insert(flowAccess).values({ flowId, tenantId: ctx.tenantId, linkKey: newKey(16), ...v }).onConflictDoUpdate({ target: flowAccess.flowId, set: v });
      await this.log(tx, ctx, "flow.access_changed", "flow", flowId, { name: f.name, ...options });
    });
    return this.access(ctx, flowId);
  }

  /** O endereço anterior para de receber pedidos na hora; os casos já abertos seguem com o acompanhamento deles. */
  async rotate(ctx: TenantCtx, flowId: string) {
    await this.on(ctx, async (tx) => {
      const f = await this.process(tx, flowId);
      const [row] = await tx.update(flowAccess).set({ linkKey: newKey(16), updatedBy: ctx.identityId, updatedAt: new Date() }).where(and(eq(flowAccess.flowId, flowId), eq(flowAccess.link, true))).returning({ id: flowAccess.flowId });
      if (!row) throw new ConflictException({ code: "link_off" });
      await this.log(tx, ctx, "flow.link_rotated", "flow", flowId, { name: f.name });
    });
    return this.access(ctx, flowId);
  }

  /** Quem perdeu o endereço de acompanhamento recebe outro da equipe; o anterior deixa de valer. */
  retrack(ctx: TenantCtx, instanceId: string) {
    const token = newKey(32);
    return this.on(ctx, async (tx) => {
      const [i] = await tx.update(flowInstances).set({ trackHash: hashToken(token) }).where(and(eq(flowInstances.id, instanceId), eq(flowInstances.origin, "link"))).returning({ flowId: flowInstances.flowId, number: flowInstances.number });
      if (!i) throw notFound("flow_instance");
      await this.log(tx, ctx, "flow.track_rotated", "flow", i.flowId, { instanceId, case: i.number });
      return { token };
    });
  }

  // ---------- O que quem é de fora enxerga ----------
  private async startInfo(tx: Tx, ctx: TenantCtx, flowId: string) {
    const { f, start } = await this.flow.startable(tx, flowId);
    const [t] = await tx.select({ name: tenants.name, currency: tenants.currency }).from(tenants).where(eq(tenants.id, ctx.tenantId)).limit(1);
    return { id: f.id, name: f.name, description: f.description, organization: t!.name, currency: t!.currency, form: formOf(start) };
  }

  private async view(tx: Tx, i: Instance) {
    const [f] = await tx.select({ name: flows.name, showSteps: flowAccess.showSteps, showMap: flowAccess.showMap, showPeople: flowAccess.showPeople, showAnswers: flowAccess.showAnswers, message: flowAccess.message, organization: tenants.name, currency: tenants.currency }).from(flows)
      .innerJoin(tenants, eq(tenants.id, flows.tenantId)).leftJoin(flowAccess, eq(flowAccess.flowId, flows.id)).where(eq(flows.id, i.flowId)).limit(1);
    const model = await this.runtime.model(tx, i.versionId);
    const steps = await tx.select({ nodeId: flowSteps.nodeId, name: flowSteps.nodeName, type: flowSteps.nodeType, event: flowSteps.event, detail: flowSteps.detail, by: identities.name, at: flowSteps.createdAt })
      .from(flowSteps).leftJoin(identities, eq(identities.id, flowSteps.actorId)).where(eq(flowSteps.instanceId, i.id)).orderBy(asc(flowSteps.seq)).limit(2000);
    // Trabalho que falhou também marca onde o caso está; que ele falhou é assunto da equipe.
    const open = await tx.select({ id: flowJobs.id, nodeId: flowJobs.nodeId, name: flowJobs.nodeName, external: flowJobs.external, instructions: flowJobs.instructions, outcomes: flowJobs.outcomes, dueAt: flowJobs.dueAt, kind: flowJobs.kind, status: flowJobs.status,
      who: sql<string | null>`coalesce(${identities.name}, ${teams.name})`, role: flowJobs.assigneeRole, since: flowJobs.createdAt })
      .from(flowJobs).leftJoin(identities, eq(identities.id, flowJobs.assigneeId)).leftJoin(teams, eq(teams.id, flowJobs.assigneeTeamId))
      .where(and(eq(flowJobs.instanceId, i.id), inArray(flowJobs.status, ["queued", "running", "waiting", "failed"]))).orderBy(asc(flowJobs.id));
    const jobs = i.status === "running" ? open.filter((j) => (j.kind === "task" || j.kind === "call") && (j.status === "waiting" || j.status === "queued")) : [];
    const showSteps = f!.showSteps ?? false;
    const all = ((i.state as InstanceState).variables.data ?? {}) as Record<string, unknown>;
    // Campos das etapas de quem pediu pelas quais o caso já passou.
    const reached = new Set(steps.map((s) => s.nodeId));
    const fields = byKey(requesterNodes(model).filter((n) => reached.has(n.id)).flatMap((n) => formOf(n))).filter((x) => Object.hasOwn(all, x.key));
    const tasks = jobs.filter((j) => j.external).map(({ nodeId, ...j }) => ({ id: j.id, name: j.name, instructions: j.instructions, dueAt: j.dueAt, outcomes: j.outcomes?.map((o) => ({ key: o.key, label: o.label, commentRequired: o.commentRequired })) ?? null, reason: reasonFor(steps, nodeId), form: formOf(model.nodes[nodeId]) }));

    /** O que uma etapa da equipe conta: quem fez, o que escolheu e, se foi marcada no desenho, o que preencheu e comentou. */
    const told = (s: (typeof steps)[number], d: { label?: string; comment?: string | null; data?: Record<string, unknown> }): Partial<CaseEvent> => {
      const node = model.nodes[s.nodeId ?? ""];
      const read = f!.showAnswers ? sharedFields(node).filter((x) => d.data && Object.hasOwn(d.data, x.key)) : [];
      return {
        ...(f!.showPeople && s.by ? { by: s.by } : {}), ...(f!.showAnswers && d.label ? { answer: d.label } : {}),
        ...(f!.showAnswers && node?.config?.shared && d.comment ? { body: d.comment } : {}),
        // O que foi respondido naquela hora, não o que outra etapa mudou depois.
        ...(read.length ? { fields: read, data: Object.fromEntries(read.map((x) => [x.key, d.data![x.key]])) } : {}),
      };
    };
    const events: CaseEvent[] = [{ kind: "received", at: i.startedAt }];
    for (const s of steps) {
      const d = s.detail as { external?: boolean; label?: string; comment?: string | null; data?: Record<string, unknown>; message?: { title: string; body: string | null } };
      if (s.event === "completed" && (s.type === "userTask" || s.type === "callActivity")) { if (d.external) events.push({ kind: "answered", name: s.name, ...(d.label ? { answer: d.label } : {}), at: s.at }); else if (showSteps) events.push({ kind: "step", name: s.name, ...told(s, d), at: s.at }); }
      else if (s.event === "completed" && d.message) events.push({ kind: "message", title: d.message.title, body: d.message.body, at: s.at });
      else if (s.event === "cancelled") events.push({ kind: "cancelled", at: s.at });
    }
    if (i.status === "completed") events.push({ kind: "finished", name: showSteps ? steps.findLast((s) => s.type === "endEvent")?.name ?? null : null, at: i.finishedAt! });
    const [drawing] = f!.showMap ? await tx.select({ xml: flowVersions.xml }).from(flowVersions).where(eq(flowVersions.id, i.versionId)).limit(1) : [];
    const entered = steps.filter((s) => s.event === "entered").map((s) => ({ nodeId: s.nodeId, via: (s.detail as { via?: string }).via }));
    return {
      id: i.id, number: i.number, title: i.title, process: f!.name, organization: f!.organization, message: f!.message, currency: f!.currency, startedAt: i.startedAt, finishedAt: i.finishedAt,
      // Falha de uma etapa é assunto da equipe: para quem pediu, o caso segue em andamento.
      status: i.status === "completed" || i.status === "cancelled" ? i.status : tasks.length ? ("waiting" as const) : ("running" as const),
      current: showSteps ? jobs.filter((j) => !j.external && j.name).map((j) => ({ name: j.name!, since: j.since, ...(f!.showPeople ? { who: j.who, role: j.role } : {}) })) : [],
      map: drawing ? { xml: publicXml(drawing.xml), trail: trailOf(model, entered, open.map((j) => j.nodeId)) } : null, tasks, events, fields, data: Object.fromEntries(fields.map((x) => [x.key, all[x.key]])),
    };
  }

  private async answer(tx: Tx, ctx: TenantCtx, instanceId: string, taskId: string, input: Answer) {
    const l = await this.runtime.lock(tx, taskId, ["waiting"]);
    if (!l || l.inst.id !== instanceId || l.job.kind !== "task" || !l.job.external) throw new ConflictException({ code: "already_done" });
    await this.flow.finishTask(tx, ctx, l, input, true);
    const [i] = await tx.select().from(flowInstances).where(eq(flowInstances.id, instanceId)).limit(1);
    return this.view(tx, i!);
  }

  /** Só arquivos que aparecem nos dados que a pessoa enxerga. */
  private async file(tx: Tx, i: Instance, id: string) {
    const v = await this.view(tx, i);
    const seen = [v, ...v.events].flatMap(({ data, fields }) => (fields ?? []).filter((f) => f.type === "file").flatMap((f) => (data?.[f.key] as { id: string }[] | null) ?? []));
    if (!seen.some((x) => x.id === id)) throw notFound("flow_file");
    const [f] = await tx.select({ name: flowFiles.fileName, key: flowFiles.storageKey }).from(flowFiles).where(eq(flowFiles.id, id)).limit(1);
    if (!f) throw notFound("flow_file");
    return { fileName: f.name, data: await this.store.get(f.key) };
  }

  // ---------- Portal do cliente ----------
  processes(ctx: TenantCtx) {
    return this.tx(ctx, async (tx) => {
      if (!(await tenantLimits(tx, ctx.tenantId)).modules.flow) return [];
      return tx.select({ id: flows.id, name: flows.name, description: flows.description }).from(flows).innerJoin(flowAccess, eq(flowAccess.flowId, flows.id))
        .where(and(eq(flowAccess.portal, true), eq(flows.status, "active"))).orderBy(asc(flows.name)).limit(200);
    });
  }

  private async inPortal(tx: Tx, flowId: string) {
    const [a] = await tx.select({ ok: flowAccess.portal }).from(flowAccess).where(eq(flowAccess.flowId, flowId)).limit(1);
    if (!a?.ok) throw notFound("flow");
  }

  portalForm(ctx: TenantCtx, flowId: string) { return this.on(ctx, async (tx) => { await this.inPortal(tx, flowId); return this.startInfo(tx, ctx, flowId); }); }

  portalStart(ctx: TenantCtx, flowId: string, data: Record<string, unknown>) {
    return this.on(ctx, async (tx) => {
      await this.inPortal(tx, flowId);
      const [me] = await tx.select({ name: identities.name, email: identities.email, company: clientOrgs.name }).from(identities)
        .leftJoin(clientContacts, and(eq(clientContacts.identityId, identities.id), eq(clientContacts.status, "active"))).leftJoin(clientOrgs, eq(clientOrgs.id, clientContacts.clientOrgId))
        .where(eq(identities.id, ctx.identityId)).limit(1);
      const r = await this.flow.startIn(tx, ctx, flowId, data, { from: { origin: "portal", name: me!.name, email: me!.email, company: me!.company } });
      return { id: r.instanceId, number: r.number };
    });
  }

  private own(ctx: TenantCtx) { return and(eq(flowInstances.startedBy, ctx.identityId), eq(flowInstances.origin, "portal")); }

  cases(ctx: TenantCtx) {
    return this.tx(ctx, (tx) => tx.select({ id: flowInstances.id, number: flowInstances.number, title: flowInstances.title, process: flows.name, startedAt: flowInstances.startedAt, finishedAt: flowInstances.finishedAt,
      status: sql<string>`CASE WHEN ${flowInstances.status} IN ('completed', 'cancelled') THEN ${flowInstances.status} WHEN ${flowInstances.status} = 'running' AND EXISTS (SELECT 1 FROM flow_jobs j WHERE j.tenant_id = flow_instances.tenant_id
        AND j.instance_id = flow_instances.id AND j.external AND j.status = 'waiting') THEN 'waiting' ELSE 'running' END` })
      .from(flowInstances).innerJoin(flows, eq(flows.id, flowInstances.flowId)).where(this.own(ctx)).orderBy(desc(flowInstances.id)).limit(200));
  }

  private mineIn<T>(ctx: TenantCtx, id: string, fn: (tx: Tx, i: Instance) => Promise<T>) {
    return this.on(ctx, async (tx) => {
      const [i] = await tx.select().from(flowInstances).where(and(eq(flowInstances.id, id), this.own(ctx))).limit(1);
      if (!i) throw notFound("flow_instance");
      return fn(tx, i);
    });
  }
  portalCase(ctx: TenantCtx, id: string) { return this.mineIn(ctx, id, (tx, i) => this.view(tx, i)); }
  portalAnswer(ctx: TenantCtx, id: string, taskId: string, b: Answer) { return this.mineIn(ctx, id, (tx) => this.answer(tx, ctx, id, taskId, b)); }
  portalFile(ctx: TenantCtx, id: string, fileId: string) { return this.mineIn(ctx, id, (tx, i) => this.file(tx, i, fileId)); }

  // ---------- Link público: sem conta, o segredo do endereço é a credencial ----------
  private async anonymous<T>(tenantId: string, ip: string | null, fn: (tx: Tx, ctx: TenantCtx) => Promise<T>) {
    const ctx: TenantCtx = { tenantId, identityId: "", role: "requester", ip };
    return this.on(ctx, async (tx) => {
      if (trialExpired(await tenantLimits(tx, tenantId))) throw new ConflictException({ code: "flow_not_active" });
      return fn(tx, ctx);
    });
  }

  private async linked<T>(key: string, ip: string | null, fn: (tx: Tx, ctx: TenantCtx, flowId: string) => Promise<T>) {
    const [a] = await withContext(this.db, {}, (tx) => tx.execute(sql`SELECT * FROM flow_link_resolve(${key.slice(0, 64)})`)).catch(mapDbError) as unknown as { tenant_id: string; flow_id: string }[];
    if (!a) throw new NotFoundException({ code: "unknown_link" });
    return this.anonymous(a.tenant_id, ip, (tx, ctx) => fn(tx, ctx, a.flow_id));
  }

  private async tracked<T>(token: string, ip: string | null, fn: (tx: Tx, ctx: TenantCtx, i: Instance) => Promise<T>) {
    const [a] = await withContext(this.db, {}, (tx) => tx.execute(sql`SELECT * FROM flow_track_resolve(${hashToken(token)})`)).catch(mapDbError) as unknown as { tenant_id: string; instance_id: string }[];
    if (!a) throw new NotFoundException({ code: "unknown_link" });
    return this.anonymous(a.tenant_id, ip, async (tx, ctx) => {
      const [i] = await tx.select().from(flowInstances).where(eq(flowInstances.id, a.instance_id)).limit(1);
      return fn(tx, ctx, i!);
    });
  }

  publicForm(key: string) { return this.linked(key, null, async (tx, ctx, flowId) => { const { id: _, ...info } = await this.startInfo(tx, ctx, flowId); return info; }); }

  publicStart(key: string, ip: string | null, b: PublicStart) {
    const token = newKey(32);
    return this.linked(key, ip, async (tx, ctx, flowId) => {
      const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(flowInstances)
        .where(and(eq(flowInstances.flowId, flowId), eq(flowInstances.origin, "link"), sql`${flowInstances.startedAt} > now() - interval '1 day'`)) as [{ n: number }];
      if (n >= DAY_REQUESTS) throw tooMany("daily_limit");
      const r = await this.flow.startIn(tx, ctx, flowId, b.data, { from: { origin: "link", name: b.name, email: b.email, company: b.company || null, trackHash: hashToken(token) } });
      return { token, number: r.number };
    });
  }

  private async put(tx: Tx, ctx: TenantCtx, flowId: string, f: { name: string; type: string; body: Buffer }, key: string, id: string) {
    if (f.body.length > PUBLIC_FILE_BYTES) throw new BadRequestException({ code: "file_too_large" });
    const [{ used }] = await tx.select({ used: sql<string>`coalesce(sum(${flowFiles.sizeBytes}), 0)` }).from(flowFiles)
      .where(and(sql`${flowFiles.flowId} IS NOT NULL`, sql`${flowFiles.createdAt} > now() - interval '1 day'`)) as [{ used: string }];
    if (Number(used) + f.body.length > DAY_BYTES) throw tooMany("daily_limit");
    const sha256 = await this.store.put(key, f.body);
    const [row] = await tx.insert(flowFiles).values({ id, tenantId: ctx.tenantId, flowId, fileName: f.name, contentType: f.type, sizeBytes: f.body.length, storageKey: key, sha256 })
      .returning({ id: flowFiles.id, name: flowFiles.fileName, size: flowFiles.sizeBytes });
    await this.log(tx, ctx, "flow.file_uploaded", "flow_file", id, { name: f.name, size: f.body.length, origin: "link" });
    return row!;
  }

  /** Arquivo de quem não tem conta: fica preso ao processo até o formulário ser enviado. */
  private async upload(open: (fn: (tx: Tx, ctx: TenantCtx, flowId: string) => Promise<{ id: string }>) => Promise<{ id: string }>, f: { name: string; type: string; body: Buffer }) {
    const id = randomUUID();
    let key: string | undefined;
    try { return await open((tx, ctx, flowId) => { key = `${ctx.tenantId}/flow/${id}`; return this.put(tx, ctx, flowId, f, key, id); }); }
    catch (e) { if (key) await this.store.remove(key); throw e; }
  }
  publicUpload(key: string, ip: string | null, f: { name: string; type: string; body: Buffer }) { return this.upload((fn) => this.linked(key, ip, fn), f); }
  trackUpload(token: string, ip: string | null, f: { name: string; type: string; body: Buffer }) {
    return this.upload((fn) => this.tracked(token, ip, async (tx, ctx, i) => {
      const [open] = await tx.select({ id: flowJobs.id }).from(flowJobs).where(and(eq(flowJobs.instanceId, i.id), eq(flowJobs.external, true), inArray(flowJobs.status, ["waiting"]))).limit(1);
      if (!open) throw new ConflictException({ code: "already_done" }); // nada esperando resposta: não há onde usar o arquivo
      return fn(tx, ctx, i.flowId);
    }), f);
  }

  track(token: string) { return this.tracked(token, null, async (tx, _, i) => { const { id: __, ...v } = await this.view(tx, i); return v; }); }
  trackAnswer(token: string, ip: string | null, taskId: string, b: Answer) { return this.tracked(token, ip, async (tx, ctx, i) => { const { id: _, ...v } = await this.answer(tx, ctx, i.id, taskId, b); return v; }); }
  trackFile(token: string, fileId: string) { return this.tracked(token, null, (tx, _, i) => this.file(tx, i, fileId)); }
}

/**
 * Motivo da devolução: o comentário da decisão que levou direto a esta etapa. Só ele: qualquer outra coisa que tenha
 * acontecido no meio encerra a busca, para comentário interno de outra etapa não aparecer.
 */
function reasonFor(steps: { nodeId: string | null; type: string | null; event: string; detail: Record<string, unknown> }[], nodeId: string): string | null {
  let k = steps.findLastIndex((s) => s.event === "entered" && s.nodeId === nodeId) - 1;
  while (k >= 0 && steps[k]!.event === "entered" && steps[k]!.type?.endsWith("Gateway")) k--;
  const s = steps[k];
  return s?.event === "completed" && s.type === "userTask" && !s.detail.external ? (s.detail.comment as string | null) ?? null : null;
}

const uuid = new ParseUUIDPipe({ version: undefined });
const nameSchema = z.object({ name: z.string().trim().min(1).max(300) });
function binary(req: Request, name: string, type: string | undefined) {
  const body = req.body as unknown;
  if (!Buffer.isBuffer(body)) throw new BadRequestException({ code: "expected_octet_stream" });
  if (!body.length) throw new BadRequestException({ code: "empty_file" });
  if (body.length > MAX_ATTACHMENT_BYTES) throw new BadRequestException({ code: "file_too_large" });
  return { name, body, type: type && type.length <= 200 && /^[\w.+-]+\/[\w.+-]+$/.test(type) ? type : "application/octet-stream" };
}
/** Sempre como download: nada enviado por alguém é aberto na origem da aplicação. */
function send(res: Response, f: { fileName: string; data: Buffer }) {
  res.set({ "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(f.fileName)}`, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store" });
  return new StreamableFile(f.data);
}

@Controller("flows")
export class FlowAccessController {
  constructor(private readonly svc: ExternalService) {}
  @Get(":id/access") @Tenant("admin", "manager") get(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.access(c, id); }
  @Put(":id/access") @Tenant("admin", "manager") save(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(accessSchema)) b: Access) { return this.svc.saveAccess(c, id, b); }
  @Post(":id/access/rotate") @HttpCode(200) @Tenant("admin", "manager") rotate(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.rotate(c, id); }
  @Post("instances/:id/tracking") @HttpCode(200) @Tenant("admin", "manager", "coordinator") retrack(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.retrack(c, id); }
}

@Controller("portal")
@Tenant("requester")
export class PortalFlowsController {
  constructor(private readonly svc: ExternalService, private readonly flow: FlowService) {}
  @Get("processes") list(@Ctx() c: TenantCtx) { return this.svc.processes(c); }
  @Get("processes/:id") form(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.portalForm(c, id); }
  @Post("processes/:id/start") start(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(startSchema)) b: z.infer<typeof startSchema>) { return this.svc.portalStart(c, id, b.data); }
  @Get("cases") cases(@Ctx() c: TenantCtx) { return this.svc.cases(c); }
  @Get("cases/:id") one(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.portalCase(c, id); }
  @Post("cases/:id/tasks/:task") @HttpCode(200)
  answer(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Param("task", uuid) task: string, @Body(new ZodPipe(completeSchema)) b: CompleteTask) { return this.svc.portalAnswer(c, id, task, b); }
  @Post("files") upload(@Ctx() c: TenantCtx, @Query(new ZodPipe(nameSchema)) q: { name: string }, @Headers("x-file-type") type: string | undefined, @Req() req: Request) {
    const f = binary(req, q.name, type);
    return this.flow.upload(c, f.name, f.type, f.body);
  }
  @Get("cases/:id/files/:file") async file(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Param("file", uuid) file: string, @Res({ passthrough: true }) res: Response) { return send(res, await this.svc.portalFile(c, id, file)); }
}

const PER_MIN = Number(process.env.PUBLIC_RATE_LIMIT_PER_MIN ?? 10);
const limit = (n: number) => Throttle({ default: { ttl: 60_000, limit: n } });

@Controller("public")
export class PublicRequestsController {
  constructor(private readonly svc: ExternalService) {}
  @Get("requests/:key") @limit(PER_MIN * 6) @Header("Cache-Control", "no-store") form(@Param("key") key: string) { return this.svc.publicForm(key); }
  @Post("requests/:key") @limit(PER_MIN) start(@Param("key") key: string, @Body(new ZodPipe(publicStartSchema)) b: PublicStart, @Req() req: Request) { return this.svc.publicStart(key, req.ip ?? null, b); }
  @Post("requests/:key/files") @limit(PER_MIN * 2)
  upload(@Param("key") key: string, @Query(new ZodPipe(nameSchema)) q: { name: string }, @Headers("x-file-type") type: string | undefined, @Req() req: Request) { return this.svc.publicUpload(key, req.ip ?? null, binary(req, q.name, type)); }
  @Get("track/:token") @limit(PER_MIN * 6) @Header("Cache-Control", "no-store") track(@Param("token") token: string) { return this.svc.track(token); }
  @Post("track/:token/tasks/:task") @HttpCode(200) @limit(PER_MIN)
  answer(@Param("token") token: string, @Param("task", uuid) task: string, @Body(new ZodPipe(completeSchema)) b: CompleteTask, @Req() req: Request) { return this.svc.trackAnswer(token, req.ip ?? null, task, b); }
  @Post("track/:token/files") @limit(PER_MIN * 2)
  trackUpload(@Param("token") token: string, @Query(new ZodPipe(nameSchema)) q: { name: string }, @Headers("x-file-type") type: string | undefined, @Req() req: Request) { return this.svc.trackUpload(token, req.ip ?? null, binary(req, q.name, type)); }
  @Get("track/:token/files/:file") @limit(PER_MIN * 6) async file(@Param("token") token: string, @Param("file", uuid) file: string, @Res({ passthrough: true }) res: Response) { return send(res, await this.svc.trackFile(token, file)); }
}
