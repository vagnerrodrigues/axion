import { Injectable } from "@nestjs/common";
import { and, eq, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { filled, recordSearch, recordTitle, sameShape, uniqueValue, type FormField, type FormSpec } from "@axion/flow";
import { flowFiles, formRecordEvents, formRecords, forms, formVersions, type Tx } from "@axion/db";
import type { TenantCtx } from "../common/tenant.guard.js";

export type RecordData = Record<string, unknown>;
/** Problema com o registro que tentar de novo não resolve. */
export class RecordError extends Error { constructor(readonly code: "form_missing" | "record_missing" | "duplicate_record", readonly detail?: { id: string; number: number; title: string }) { super(code); } }

const same = (a: unknown, b: unknown) => JSON.stringify(canon(a ?? null)) === JSON.stringify(canon(b ?? null));
/** O jsonb devolve as chaves em outra ordem: comparar sem depender dela. */
const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon)
  : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, canon(x)])) : v;
/** Campos de `after` que ficariam diferentes: { campo: [antes, depois] }. */
export const recordChanges = (before: RecordData, after: RecordData): Record<string, [unknown, unknown]> =>
  Object.fromEntries(Object.entries(after).filter(([k, v]) => !same(before[k], v)).map(([k, v]) => [k, [before[k] ?? null, v ?? null]]));

/**
 * Cadastro restrito: o técnico vê o que preencheu e o que passou por uma tarefa sua. Os demais papéis veem tudo.
 * A consulta precisa ter `form_records` no FROM.
 */
export function canSeeRecord(ctx: TenantCtx): SQL | undefined {
  if (ctx.role !== "technician") return undefined;
  return or(eq(formRecords.createdBy, ctx.identityId),
    sql`NOT EXISTS (SELECT 1 FROM forms vf JOIN form_versions vv ON vv.tenant_id = vf.tenant_id AND vv.id = vf.active_version_id
      WHERE vf.tenant_id = ${formRecords.tenantId} AND vf.id = ${formRecords.formId} AND vv.spec->>'restricted' = 'true')`,
    sql`EXISTS (SELECT 1 FROM flow_instances vi JOIN flow_jobs vj ON vj.tenant_id = vi.tenant_id AND vj.instance_id = vi.id AND vj.kind = 'task'
      WHERE vi.tenant_id = ${formRecords.tenantId} AND (vi.record_id = ${formRecords.id} OR vi.id = ${formRecords.instanceId})
      AND (vj.completed_by = ${ctx.identityId} OR vj.assignee_id = ${ctx.identityId} OR (vj.assignee_id IS NULL AND vj.assignee_role = ${ctx.role})
        OR EXISTS (SELECT 1 FROM team_members vt WHERE vt.tenant_id = vj.tenant_id AND vt.team_id = vj.assignee_team_id AND vt.identity_id = ${ctx.identityId})))`);
}

/** Um só lugar grava registro: a tela, a API e o processo passam por aqui, com numeração, valor único e histórico. */
@Injectable()
export class RecordStore {
  async activeSpec(tx: Tx, formId: string) {
    const [f] = await tx.select({ id: forms.id, name: forms.name, status: forms.status, versionId: formVersions.id, version: formVersions.version, spec: formVersions.spec }).from(forms)
      .innerJoin(formVersions, eq(formVersions.id, forms.activeVersionId)).where(eq(forms.id, formId)).limit(1);
    return f ? { ...f, spec: f.spec as FormSpec } : null;
  }

  /** Já existe outro registro ativo com este valor no campo único? */
  async assertUnique(tx: Tx, formId: string, spec: FormSpec, data: RecordData, except?: string | null) {
    const value = uniqueValue(spec, data);
    if (!value) return null;
    const [other] = await tx.select({ id: formRecords.id, number: formRecords.number, title: formRecords.title }).from(formRecords)
      .where(and(eq(formRecords.formId, formId), eq(formRecords.status, "active"), eq(formRecords.uniqueValue, value), except ? ne(formRecords.id, except) : undefined)).limit(1);
    if (other) throw new RecordError("duplicate_record", other);
    return value;
  }

  /**
   * Cria ou atualiza. O processo grava no registro que ele propõe mudar ou que já criou. `form`: campos de onde os dados
   * vieram; o que não existe mais no cadastro, ou mudou de tipo, não entra.
   */
  async save(tx: Tx, o: { tenantId: string; formId: string; data: RecordData; form: FormField[]; actorId: string | null; instanceId?: string; recordId?: string | null }) {
    const f = await this.activeSpec(tx, o.formId);
    if (!f || f.status !== "active" || !f.spec.keepRecords) throw new RecordError("form_missing");
    const from = new Map(o.form.map((x) => [x.key, x]));
    const fields = filled(f.spec.fields).filter((x) => { const y = from.get(x.key); return y && sameShape(x, y) && Object.hasOwn(o.data, x.key); });
    const incoming: RecordData = Object.fromEntries(fields.map((x) => [x.key, o.data[x.key] ?? null]));
    // A mesma trava que numera põe em fila quem grava no mesmo formulário: dois iguais ao mesmo tempo não passam.
    const [seq] = await tx.select({ last: forms.lastNumber }).from(forms).where(eq(forms.id, f.id)).for("update");
    const target = o.recordId || o.instanceId ? and(eq(formRecords.formId, f.id), or(o.recordId ? eq(formRecords.id, o.recordId) : undefined, o.instanceId ? eq(formRecords.instanceId, o.instanceId) : undefined)) : undefined;
    const [cur] = target ? await tx.select().from(formRecords).where(target).limit(1).for("update") : [];

    const data = { ...cur?.data, ...incoming };
    const unique = cur?.status === "archived" ? uniqueValue(f.spec, data) : await this.assertUnique(tx, f.id, f.spec, data, cur?.id);
    const number = cur?.number ?? seq!.last + 1;
    const values = { data, versionId: f.versionId, title: recordTitle(f.spec.fields, data) || `#${number}`, search: recordSearch(data), uniqueValue: unique, updatedBy: o.actorId };
    const changes = recordChanges(cur?.data ?? {}, incoming);
    let id = cur?.id;
    let rev = 1;
    if (cur) {
      rev = cur.rev + 1;
      await tx.update(formRecords).set({ ...values, rev }).where(eq(formRecords.id, cur.id));
    } else {
      await tx.update(forms).set({ lastNumber: number }).where(eq(forms.id, f.id));
      [{ id }] = await tx.insert(formRecords).values({ ...values, tenantId: o.tenantId, formId: f.id, number, instanceId: o.instanceId, createdBy: o.actorId }).returning({ id: formRecords.id }) as [{ id: string }];
    }
    const event = cur ? ("updated" as const) : ("created" as const);
    if (!cur || Object.keys(changes).length) await tx.insert(formRecordEvents).values({ tenantId: o.tenantId, recordId: id!, event, changes: cur ? changes : {}, instanceId: o.instanceId, actorId: o.actorId });
    const files = fields.filter((x) => x.type === "file").flatMap((x) => ((incoming[x.key] ?? []) as { id: string }[]).map((y) => y.id));
    if (files.length) await tx.update(flowFiles).set({ recordId: id }).where(and(inArray(flowFiles.id, files), isNull(flowFiles.recordId)));
    return { id: id!, number, title: values.title, rev, event };
  }
}
