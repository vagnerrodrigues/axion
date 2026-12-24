import {
  Body, ConflictException, Controller, Delete, ForbiddenException, Get, Header, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post, Query, UnprocessableEntityException,
} from "@nestjs/common";
import { and, asc, desc, eq, ilike, inArray, ne, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { approvalXml, checkSpec, filled, FLOW_LOCALES, FORM_TEMPLATES, formSpecSchema, formTemplate, teamOf, uniqueValue, type FlowIssue, type FlowLocale, type FormField, type FormSpec } from "@axion/flow";
import { flowInstances, flows, flowVersions, formRecordEvents, formRecords, forms, formVersions, identities, teams, type Db, type Tx } from "@axion/db";
import { AuditService } from "../audit/audit.service.js";
import { ApiScope } from "../auth/api-scope.js";
import { csvCell } from "../business/finance.js";
import { notFound } from "../common/errors.js";
import { Ctx, MANAGERS, Roles, STAFF, Tenant, type Role, type TenantCtx } from "../common/tenant.guard.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { InjectDb } from "../db/db.module.js";
import { ItsmBase } from "../itsm/itsm.base.js";
import { requireModule } from "../platform/modules.js";
import { FlowService } from "./flow.service.js";
import { canSeeRecord, recordChanges, RecordError, RecordStore, type RecordData } from "./records.js";

const name = z.string().trim().min(1).max(160);
const description = z.string().trim().max(2000);
const locale = z.enum(FLOW_LOCALES).default("pt-BR");
const rev = z.number().int().positive();
const createSchema = z.object({ name: name.optional(), description: description.optional(), template: z.enum(FORM_TEMPLATES).default("blank"), locale });
const updateSchema = z.object({ rev, name: name.optional(), description: description.nullable().optional(), spec: formSpecSchema.optional() });
const publishSchema = z.object({ rev, locale });
const listSchema = z.object({ archived: z.enum(["true", "false"]).transform((v) => v === "true").default(false) });
const recordsSchema = z.object({
  /** Número ou qualquer texto do registro. */
  q: z.string().trim().max(100).optional(), status: z.enum(["active", "archived"]).default("active"),
  sort: z.enum(["number", "title", "updated"]).default("number"), page: z.coerce.number().int().min(1).max(10_000).default(1), limit: z.coerce.number().int().min(1).max(100).default(50),
});
const exportSchema = recordsSchema.pick({ q: true, status: true }).extend({ locale });
const optionsSchema = z.object({ q: z.string().trim().max(100).optional() });
const data = z.record(z.string().max(80), z.unknown());
const submitSchema = z.object({ data });
const changeSchema = z.object({ rev, data });
type Records = z.output<typeof recordsSchema>;

/** Quem cuida dos cadastros: corrige e arquiva o que outras pessoas preencheram. */
const KEEPERS: Role[] = [...MANAGERS, "coordinator"];
const EXPORT_LIMIT = 10_000;
const HEAD: Record<FlowLocale, { cols: string[]; yes: string; no: string; comma: boolean }> = {
  "pt-BR": { cols: ["Número", "Criado por", "Criado em", "Alterado em"], yes: "Sim", no: "Não", comma: true },
  en: { cols: ["Number", "Created by", "Created at", "Updated at"], yes: "Yes", no: "No", comma: false },
  es: { cols: ["Número", "Creado por", "Creado el", "Modificado el"], yes: "Sí", no: "No", comma: true },
};

@Injectable()
export class FormsService extends ItsmBase {
  constructor(@InjectDb() db: Db, audit: AuditService, private readonly flow: FlowService, private readonly store: RecordStore) { super(db, audit); }

  private async on<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>) {
    try {
      return await this.tx(ctx, async (tx) => { await requireModule(tx, ctx.tenantId, "flow"); return fn(tx); });
    } catch (e) {
      if (e instanceof RecordError) throw new ConflictException({ code: e.code, record: e.detail });
      throw e;
    }
  }

  // ---------- Biblioteca ----------
  templates(l: FlowLocale) { return FORM_TEMPLATES.map((key) => { const t = formTemplate(key, l); return { key, name: t.name, description: t.description, fields: filled(t.spec.fields).length, approval: !!t.spec.approver, keepRecords: t.spec.keepRecords }; }); }

  list(ctx: TenantCtx, archived: boolean) {
    return this.on(ctx, async (tx) => {
      const manager = MANAGERS.includes(ctx.role);
      const rows = await tx.select({ id: forms.id, name: forms.name, description: forms.description, status: forms.status, updatedAt: forms.updatedAt, version: formVersions.version,
        spec: sql<FormSpec>`coalesce(${formVersions.spec}, ${forms.draft})`, hasUnpublishedChanges: sql<boolean>`${forms.draft} IS DISTINCT FROM ${formVersions.spec}`, flowId: flows.id,
        records: sql<number>`(SELECT count(*)::int FROM form_records WHERE form_records.tenant_id = ${forms.tenantId} AND form_records.form_id = ${forms.id} AND form_records.status = 'active' AND ${canSeeRecord(ctx) ?? sql`true`})`,
        pending: sql<number>`(SELECT count(*)::int FROM flow_instances i WHERE i.tenant_id = ${flows.tenantId} AND i.flow_id = ${flows.id} AND i.status IN ('running', 'failed') ${ctx.role === "technician" ? sql`AND i.started_by = ${ctx.identityId}` : sql``})`,
      }).from(forms).leftJoin(formVersions, eq(formVersions.id, forms.activeVersionId)).leftJoin(flows, eq(flows.formId, forms.id))
        .where(archived ? eq(forms.status, "archived") : manager ? ne(forms.status, "archived") : eq(forms.status, "active")).orderBy(asc(forms.name)).limit(500);
      return rows.map(({ spec, hasUnpublishedChanges, ...r }) => ({ ...r, hasUnpublishedChanges: manager && hasUnpublishedChanges, fields: filled(spec.fields).length, keepRecords: spec.keepRecords, approval: !!spec.approver, restricted: spec.restricted }));
    });
  }

  private async form(tx: Tx, ctx: TenantCtx, id: string, lock = false) {
    const q = tx.select().from(forms).where(eq(forms.id, id)).limit(1);
    const [f] = lock ? await q.for("update") : await q;
    if (!f || (!MANAGERS.includes(ctx.role) && f.status !== "active")) throw notFound("form");
    return { ...f, draft: f.draft as FormSpec };
  }

  get(ctx: TenantCtx, id: string) {
    return this.on(ctx, async (tx) => {
      const f = await this.form(tx, ctx, id);
      const manager = MANAGERS.includes(ctx.role);
      const active = await this.store.activeSpec(tx, id);
      const [managed] = await tx.select({ id: flows.id, status: flows.status }).from(flows).where(eq(flows.formId, id)).limit(1);
      const versions = manager ? await tx.select({ version: formVersions.version, publishedAt: formVersions.publishedAt, publishedBy: identities.name }).from(formVersions)
        .leftJoin(identities, eq(identities.id, formVersions.publishedBy)).where(eq(formVersions.formId, id)).orderBy(desc(formVersions.version)).limit(100) : [];
      return {
        id: f.id, name: f.name, description: f.description, status: f.status, rev: f.rev, updatedAt: f.updatedAt, records: f.lastNumber, flowId: managed?.id ?? null, currency: await this.flow.currency(tx, ctx),
        version: active?.version ?? null, spec: active?.spec ?? null, approverName: await this.ownerName(tx, active?.spec.approver),
        ...(manager ? { draft: f.draft, versions, issues: await this.issues(tx, f), usedBy: await this.usedBy(tx, id), hasUnpublishedChanges: !active || Object.keys(recordChanges({ s: active.spec }, { s: f.draft })).length > 0 } : {}),
        can: { design: manager, export: KEEPERS.includes(ctx.role), archive: KEEPERS.includes(ctx.role) },
      };
    });
  }

  /** Nome da pessoa ou da equipe; papel devolve nulo e a tela traduz. */
  private async ownerName(tx: Tx, spec?: string) {
    if (!spec) return null;
    const team = teamOf(spec);
    if (team) return (await tx.select({ n: teams.name }).from(teams).where(eq(teams.id, team)).limit(1))[0]?.n ?? null;
    return z.uuid().safeParse(spec).success ? (await tx.select({ n: identities.name }).from(identities).where(eq(identities.id, spec)).limit(1))[0]?.n ?? null : null;
  }

  /** Processos e formulários que apontam para este. */
  private async usedBy(tx: Tx, id: string) {
    const like = `%${id}%`;
    const inFlows = await tx.select({ id: flows.id, name: flows.name, status: flows.status }).from(flows).leftJoin(flowVersions, eq(flowVersions.id, flows.activeVersionId))
      .where(and(ne(flows.status, "archived"), sql`${flows.formId} IS DISTINCT FROM ${id}`, or(sql`${flows.draftXml} LIKE ${like}`, sql`${flowVersions.xml} LIKE ${like}`))).orderBy(asc(flows.name)).limit(100);
    const inForms = await tx.select({ id: forms.id, name: forms.name, status: forms.status }).from(forms).leftJoin(formVersions, eq(formVersions.id, forms.activeVersionId))
      .where(and(ne(forms.status, "archived"), ne(forms.id, id), or(sql`${forms.draft}::text LIKE ${like}`, sql`${formVersions.spec}::text LIKE ${like}`))).orderBy(asc(forms.name)).limit(100);
    return [...inFlows.map((x) => ({ kind: "flow" as const, ...x })), ...inForms.map((x) => ({ kind: "form" as const, ...x }))];
  }

  private async issues(tx: Tx, f: { id: string; draft: FormSpec; lastNumber: number }): Promise<FlowIssue[]> {
    // Só importa manter o tipo do campo quando já há registro usando.
    const earlier: FormField[] = f.lastNumber ? (await tx.select({ spec: formVersions.spec }).from(formVersions).where(eq(formVersions.formId, f.id)).orderBy(desc(formVersions.version)).limit(200)).flatMap((v) => (v.spec as FormSpec).fields) : [];
    const spec = f.draft;
    const refs: Parameters<FlowService["missing"]>[1] = spec.fields.flatMap((x) => (x.type === "record" && !(x.formId === f.id && spec.keepRecords) ? [{ nodeId: x.label, kind: "registry" as const, id: x.formId }] : []));
    const team = teamOf(spec.approver ?? "");
    if (team) refs.push({ nodeId: "", kind: "team", id: team });
    else if (z.uuid().safeParse(spec.approver).success) refs.push({ nodeId: "", kind: "member", id: spec.approver! });
    return [...checkSpec(spec, earlier), ...(await this.flow.missing(tx, refs)).map((i) => (i.detail === "registry" ? { code: "unknown_registry", detail: i.nodeId } : { code: "unknown_approver" }))];
  }

  create(ctx: TenantCtx, b: z.output<typeof createSchema>) {
    return this.on(ctx, async (tx) => {
      const t = formTemplate(b.template, b.locale);
      const [f] = await tx.insert(forms).values({ tenantId: ctx.tenantId, name: b.name ?? t.name, description: b.description ?? (t.description || null), draft: t.spec, createdBy: ctx.identityId, updatedBy: ctx.identityId })
        .returning({ id: forms.id, name: forms.name, rev: forms.rev, status: forms.status });
      await this.log(tx, ctx, "form.created", "form", f!.id, { name: f!.name, template: b.template });
      return f!;
    });
  }

  private async editable(tx: Tx, ctx: TenantCtx, id: string, rev?: number) {
    const f = await this.form(tx, ctx, id, true);
    if (f.status === "archived") throw new ConflictException({ code: "form_archived" });
    if (rev !== undefined && f.rev !== rev) throw new ConflictException({ code: "version_conflict", currentRev: f.rev });
    return f;
  }

  /** Salva o rascunho; o que está publicado segue valendo. */
  update(ctx: TenantCtx, id: string, b: z.output<typeof updateSchema>) {
    return this.on(ctx, async (tx) => {
      const f = await this.editable(tx, ctx, id, b.rev);
      const [row] = await tx.update(forms).set({ name: b.name, description: b.description, draft: b.spec, rev: f.rev + 1, updatedBy: ctx.identityId }).where(eq(forms.id, id)).returning();
      await this.log(tx, ctx, "form.updated", "form", id, { fields: Object.keys(b).filter((k) => k !== "rev") });
      return { id, rev: row!.rev, issues: await this.issues(tx, { ...row!, draft: row!.draft as FormSpec }) };
    });
  }

  /** O rascunho vira versão. Com aprovador, o AXION mantém o processo que aprova; o que está em andamento segue como começou. */
  publish(ctx: TenantCtx, id: string, b: z.output<typeof publishSchema>) {
    return this.on(ctx, async (tx) => {
      const f = await this.editable(tx, ctx, id, b.rev);
      const issues = await this.issues(tx, f);
      if (issues.length) throw new UnprocessableEntityException({ code: "form_not_ready", issues });
      const before = await this.store.activeSpec(tx, id);
      let version = before?.version ?? 0;
      let versionId = before?.versionId;
      if (!before || Object.keys(recordChanges({ s: before.spec }, { s: f.draft })).length) {
        [{ id: versionId }] = await tx.insert(formVersions).values({ tenantId: ctx.tenantId, formId: id, version: ++version, spec: f.draft, publishedBy: ctx.identityId }).returning({ id: formVersions.id }) as [{ id: string }];
      }
      if (f.lastNumber && before?.spec.uniqueKey !== f.draft.uniqueKey) await this.reindexUnique(tx, id, f.draft);
      const [row] = await tx.update(forms).set({ status: "active", activeVersionId: versionId, rev: f.rev + 1, updatedBy: ctx.identityId }).where(eq(forms.id, id)).returning({ id: forms.id, rev: forms.rev, status: forms.status });
      await this.flow.syncManaged(tx, ctx, f, f.draft.approver ? approvalXml({ name: f.name, formId: id, version, spec: f.draft, locale: b.locale }) : null);
      await this.log(tx, ctx, "form.published", "form", id, { name: f.name, version, approval: !!f.draft.approver, keepRecords: f.draft.keepRecords });
      return { ...row!, version };
    });
  }

  /** O campo que não pode repetir mudou: recalcula os registros que já existem e recusa se houver repetidos. */
  private async reindexUnique(tx: Tx, formId: string, spec: FormSpec) {
    const rows = await tx.select({ id: formRecords.id, number: formRecords.number, title: formRecords.title, status: formRecords.status, data: formRecords.data }).from(formRecords).where(eq(formRecords.formId, formId));
    const seen = new Map<string, { id: string; number: number; title: string }>();
    const values = rows.map((r) => ({ ...r, value: uniqueValue(spec, r.data) }));
    for (const r of values) if (r.value && r.status === "active") {
      const other = seen.get(r.value);
      if (other) throw new RecordError("duplicate_record", { id: other.id, number: other.number, title: other.title });
      seen.set(r.value, r);
    }
    await tx.update(formRecords).set({ uniqueValue: null }).where(eq(formRecords.formId, formId));
    await tx.execute(sql`UPDATE form_records r SET unique_value = v.value FROM jsonb_to_recordset(${JSON.stringify(values.map((v) => ({ id: v.id, value: v.value })))}::jsonb) AS v(id uuid, value text)
      WHERE r.id = v.id AND r.form_id = ${formId} AND v.value IS NOT NULL`);
  }

  archive(ctx: TenantCtx, id: string) {
    return this.on(ctx, async (tx) => {
      const f = await this.editable(tx, ctx, id);
      const usedBy = await this.usedBy(tx, id);
      if (usedBy.length) throw new ConflictException({ code: "form_in_use", usedBy });
      await tx.update(forms).set({ status: "archived", rev: f.rev + 1, updatedBy: ctx.identityId }).where(eq(forms.id, id));
      await this.flow.syncManaged(tx, ctx, f, null);
      await this.log(tx, ctx, "form.archived", "form", id, { name: f.name });
      return { id, status: "archived" as const };
    });
  }

  restore(ctx: TenantCtx, id: string) {
    return this.on(ctx, async (tx) => {
      const f = await this.form(tx, ctx, id, true);
      if (f.status !== "archived") throw new ConflictException({ code: "not_archived" });
      // Volta como rascunho: publicar de novo confere o aprovador e religa o processo.
      await tx.update(forms).set({ status: "draft", rev: f.rev + 1, updatedBy: ctx.identityId }).where(eq(forms.id, id));
      await this.log(tx, ctx, "form.restored", "form", id, { name: f.name });
      return { id, status: "draft" as const };
    });
  }

  // ---------- Registros ----------
  private async registry(tx: Tx, id: string) {
    const f = await this.store.activeSpec(tx, id);
    if (!f || f.status !== "active") throw notFound("form");
    if (!f.spec.keepRecords) throw new ConflictException({ code: "form_not_registry" });
    const [managed] = f.spec.approver ? await tx.select({ id: flows.id }).from(flows).where(eq(flows.formId, id)).limit(1) : [];
    return { ...f, flowId: managed?.id ?? null };
  }

  /** Preenche: vale na hora ou abre a aprovação. */
  submit(ctx: TenantCtx, id: string, input: RecordData) {
    return this.on(ctx, async (tx) => {
      const f = await this.registry(tx, id);
      if (f.flowId) return { pending: true as const, ...(await this.flow.startIn(tx, ctx, f.flowId, input, { check: (d) => this.store.assertUnique(tx, id, f.spec, d) })) };
      const { data: values } = await this.flow.readForm(tx, ctx, f.spec.fields, input);
      return { pending: false as const, ...(await this.write(tx, ctx, f, values)) };
    });
  }

  private async write(tx: Tx, ctx: TenantCtx, f: { id: string; name: string; spec: FormSpec }, values: RecordData, recordId?: string) {
    const r = await this.store.save(tx, { tenantId: ctx.tenantId, formId: f.id, data: values, form: f.spec.fields, actorId: ctx.identityId, recordId });
    await this.log(tx, ctx, `record.${r.event}`, "form_record", r.id, { formId: f.id, formName: f.name, number: r.number, title: r.title });
    return { recordId: r.id, number: r.number, title: r.title, rev: r.rev };
  }

  private where(ctx: TenantCtx, id: string, o: { q?: string; status: "active" | "archived" }) {
    const w: (SQL | undefined)[] = [eq(formRecords.formId, id), eq(formRecords.status, o.status), canSeeRecord(ctx)];
    if (o.q) {
      const number = /^#?(\d{1,9})$/.exec(o.q)?.[1];
      w.push(or(number ? eq(formRecords.number, Number(number)) : undefined, ilike(formRecords.search, `%${o.q.toLowerCase().replace(/\s+/g, " ").replace(/[\\%_]/g, "\\$&")}%`)));
    }
    return and(...w);
  }

  records(ctx: TenantCtx, id: string, o: Records) {
    return this.on(ctx, async (tx) => {
      const f = await this.registry(tx, id);
      const w = this.where(ctx, id, o);
      const [n] = await tx.select({ n: sql<number>`count(*)::int` }).from(formRecords).where(w);
      const items = await tx.select({ id: formRecords.id, number: formRecords.number, title: formRecords.title, data: formRecords.data, status: formRecords.status, createdBy: identities.name, createdAt: formRecords.createdAt, updatedAt: formRecords.updatedAt })
        .from(formRecords).leftJoin(identities, eq(identities.id, formRecords.createdBy)).where(w)
        .orderBy(o.sort === "title" ? asc(sql`lower(${formRecords.title})`) : o.sort === "updated" ? desc(formRecords.updatedAt) : desc(formRecords.number), desc(formRecords.number)).limit(o.limit).offset((o.page - 1) * o.limit);
      return { items, total: n!.n, page: o.page, limit: o.limit, fields: f.spec.fields, currency: await this.flow.currency(tx, ctx) };
    });
  }

  /** Para o campo que escolhe um registro. */
  options(ctx: TenantCtx, id: string, q?: string) {
    return this.on(ctx, async (tx) => {
      await this.registry(tx, id);
      return tx.select({ id: formRecords.id, number: formRecords.number, name: formRecords.title }).from(formRecords).where(this.where(ctx, id, { q, status: "active" })).orderBy(asc(sql`lower(${formRecords.title})`)).limit(50);
    });
  }

  async export(ctx: TenantCtx, id: string, o: z.output<typeof exportSchema>) {
    return this.on(ctx, async (tx) => {
      const f = await this.registry(tx, id);
      const rows = await tx.select({ r: formRecords, by: identities.name }).from(formRecords).leftJoin(identities, eq(identities.id, formRecords.createdBy)).where(this.where(ctx, id, o)).orderBy(asc(formRecords.number)).limit(EXPORT_LIMIT);
      const h = HEAD[o.locale];
      const cell = (v: unknown): string => {
        if (v === null || v === undefined) return "";
        if (typeof v === "boolean") return v ? h.yes : h.no;
        if (typeof v === "number") return h.comma ? String(v).replace(".", ",") : String(v);
        if (Array.isArray(v)) return v.map(cell).join(" | ");
        if (typeof v === "object") return "name" in v ? String(v.name) : Object.values(v).map(cell).join(", ");
        return String(v);
      };
      const fields = filled(f.spec.fields);
      const [num, ...rest] = h.cols;
      const lines = [[num, ...fields.map((x) => x.label), ...rest], ...rows.map(({ r, by }) => [r.number, ...fields.map((x) => cell(r.data[x.key])), by, r.createdAt.toISOString(), r.updatedAt.toISOString()])];
      await this.log(tx, ctx, "form.exported", "form", id, { name: f.name, records: rows.length });
      return `\uFEFF${lines.map((l) => l.map(csvCell).join(";")).join("\r\n")}\r\n`; // BOM: o Excel abre os acentos
    });
  }

  private async one(tx: Tx, ctx: TenantCtx, id: string, lock = false) {
    const q = tx.select().from(formRecords).where(and(eq(formRecords.id, id), canSeeRecord(ctx))).limit(1);
    const [r] = lock ? await q.for("update") : await q;
    if (!r) throw notFound("form_record");
    return { r, f: await this.registry(tx, r.formId) };
  }
  private owns(ctx: TenantCtx, r: { createdBy: string | null }) { return KEEPERS.includes(ctx.role) || r.createdBy === ctx.identityId; }

  record(ctx: TenantCtx, id: string) {
    return this.on(ctx, async (tx) => {
      const { r, f } = await this.one(tx, ctx, id);
      const history = await tx.select({ id: formRecordEvents.id, event: formRecordEvents.event, changes: formRecordEvents.changes, by: identities.name, instanceId: formRecordEvents.instanceId, caseNumber: flowInstances.number, at: formRecordEvents.createdAt })
        .from(formRecordEvents).leftJoin(identities, eq(identities.id, formRecordEvents.actorId)).leftJoin(flowInstances, eq(flowInstances.id, formRecordEvents.instanceId)).where(eq(formRecordEvents.recordId, id)).orderBy(desc(formRecordEvents.createdAt)).limit(200);
      const [change] = await tx.select({ id: flowInstances.id, number: flowInstances.number }).from(flowInstances).where(and(eq(flowInstances.recordId, id), inArray(flowInstances.status, ["running", "failed"]))).limit(1);
      const people = await tx.select({ id: identities.id, name: identities.name }).from(identities).where(inArray(identities.id, [r.createdBy, r.updatedBy].filter((x): x is string => !!x).concat("00000000-0000-0000-0000-000000000000")));
      // Campo que saiu do formulário continua aparecendo onde já tinha valor.
      const known = new Set(f.spec.fields.map((x) => x.key));
      const old = Object.keys(r.data).some((k) => !known.has(k)) ? (await tx.select({ spec: formVersions.spec }).from(formVersions).where(eq(formVersions.formId, f.id)).orderBy(desc(formVersions.version)).limit(200))
        .flatMap((v) => filled((v.spec as FormSpec).fields)).filter((x) => !known.has(x.key) && Object.hasOwn(r.data, x.key) && known.add(x.key)) : [];
      const live = r.status === "active";
      return {
        id: r.id, formId: f.id, formName: f.name, number: r.number, title: r.title, status: r.status, rev: r.rev, data: r.data, fields: f.spec.fields, oldFields: old, approval: !!f.flowId,
        createdBy: people.find((p) => p.id === r.createdBy)?.name ?? null, updatedBy: people.find((p) => p.id === r.updatedBy)?.name ?? null, createdAt: r.createdAt, updatedAt: r.updatedAt,
        change: change ?? null, history, currency: await this.flow.currency(tx, ctx),
        can: { edit: live && !change && (!!f.flowId || this.owns(ctx, r)), archive: KEEPERS.includes(ctx.role) },
      };
    });
  }

  /** Sem aprovação, corrige na hora (coordenação, gestão ou quem criou). Com aprovação, qualquer um que vê propõe a mudança. */
  change(ctx: TenantCtx, id: string, b: z.output<typeof changeSchema>) {
    return this.on(ctx, async (tx) => {
      const { r, f } = await this.one(tx, ctx, id, true);
      if (r.status !== "active") throw new ConflictException({ code: "record_archived" });
      if (r.rev !== b.rev) throw new ConflictException({ code: "version_conflict", currentRev: r.rev });
      const nothing = (d: RecordData) => { if (!Object.keys(recordChanges(r.data, d)).length) throw new ConflictException({ code: "nothing_changed" }); };
      if (f.flowId) return { pending: true as const, ...(await this.flow.startIn(tx, ctx, f.flowId, b.data, { record: r, check: (d) => { nothing(d); return this.store.assertUnique(tx, f.id, f.spec, d, id); } })) };
      if (!this.owns(ctx, r)) throw new ForbiddenException({ code: "not_your_record" });
      const { data: values } = await this.flow.readForm(tx, ctx, f.spec.fields, b.data, { recordId: id, keep: r.data });
      nothing(values);
      return { pending: false as const, ...(await this.write(tx, ctx, f, values, id)) };
    });
  }

  setRecordStatus(ctx: TenantCtx, id: string, status: "active" | "archived") {
    return this.on(ctx, async (tx) => {
      const { r, f } = await this.one(tx, ctx, id, true);
      if (r.status === status) throw new ConflictException({ code: status === "active" ? "not_archived" : "record_archived" });
      const [open] = await tx.select({ id: flowInstances.id }).from(flowInstances).where(and(eq(flowInstances.recordId, id), inArray(flowInstances.status, ["running", "failed"]))).limit(1);
      if (open) throw new ConflictException({ code: "change_pending" });
      if (status === "active") await this.store.assertUnique(tx, f.id, f.spec, r.data, id);
      await tx.update(formRecords).set({ status, rev: r.rev + 1, updatedBy: ctx.identityId }).where(eq(formRecords.id, id));
      const event = status === "active" ? ("restored" as const) : ("archived" as const);
      await tx.insert(formRecordEvents).values({ tenantId: ctx.tenantId, recordId: id, event, actorId: ctx.identityId });
      await this.log(tx, ctx, `record.${event}`, "form_record", id, { formId: f.id, formName: f.name, number: r.number, title: r.title });
      return { id, status, rev: r.rev + 1 };
    });
  }
}

const uuid = new ParseUUIDPipe({ version: undefined });

/** A equipe toda preenche e consulta; desenhar e publicar é da gestão. */
@Controller("forms")
@Tenant(...STAFF)
export class FormsController {
  constructor(private readonly svc: FormsService) {}

  @ApiScope("flows:read", "List forms") @Get() list(@Ctx() c: TenantCtx, @Query(new ZodPipe(listSchema)) q: { archived: boolean }) { return this.svc.list(c, q.archived && MANAGERS.includes(c.role)); }
  @Get("templates") templates(@Query(new ZodPipe(z.object({ locale }))) q: { locale: FlowLocale }) { return this.svc.templates(q.locale); }
  @Post() @Roles("admin", "manager") create(@Ctx() c: TenantCtx, @Body(new ZodPipe(createSchema)) b: z.output<typeof createSchema>) { return this.svc.create(c, b); }

  @ApiScope("flows:read", "Get a record with its history") @Get("records/:id") record(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.record(c, id); }
  @ApiScope("flows:run", "Change a record, or request the change when the form needs approval") @Patch("records/:id")
  change(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(changeSchema)) b: z.output<typeof changeSchema>) { return this.svc.change(c, id, b); }
  @Post("records/:id/archive") @HttpCode(200) @Roles("admin", "manager", "coordinator") archiveRecord(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.setRecordStatus(c, id, "archived"); }
  @Post("records/:id/restore") @HttpCode(200) @Roles("admin", "manager", "coordinator") restoreRecord(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.setRecordStatus(c, id, "active"); }

  @ApiScope("flows:read", "Get a form with its published fields") @Get(":id") get(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.get(c, id); }
  @Patch(":id") @Roles("admin", "manager") update(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(updateSchema)) b: z.output<typeof updateSchema>) { return this.svc.update(c, id, b); }
  @Post(":id/publish") @HttpCode(200) @Roles("admin", "manager") publish(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(publishSchema)) b: z.output<typeof publishSchema>) { return this.svc.publish(c, id, b); }
  @Delete(":id") @HttpCode(200) @Roles("admin", "manager") archive(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.archive(c, id); }
  @Post(":id/restore") @HttpCode(200) @Roles("admin", "manager") restore(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.restore(c, id); }

  @ApiScope("flows:read", "List records of a form") @Get(":id/records") records(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Query(new ZodPipe(recordsSchema)) q: Records) { return this.svc.records(c, id, q); }
  @ApiScope("flows:run", "Fill in a form: creates the record or requests approval") @Post(":id/records")
  submit(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(submitSchema)) b: { data: RecordData }) { return this.svc.submit(c, id, b.data); }
  @Get(":id/records.csv") @Roles("admin", "manager", "coordinator") @Header("Content-Type", "text/csv; charset=utf-8") @Header("Cache-Control", "no-store") @Header("Content-Disposition", "attachment; filename=\"axion.csv\"")
  export(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Query(new ZodPipe(exportSchema)) q: z.output<typeof exportSchema>) { return this.svc.export(c, id, q); }
  @Get(":id/options") options(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Query(new ZodPipe(optionsSchema)) q: { q?: string }) { return this.svc.options(c, id, q.q); }
}
