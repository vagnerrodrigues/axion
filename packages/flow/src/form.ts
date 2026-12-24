import { z } from "zod";
import type { FlowIssue } from "./parse.js";
import type { ProcessModel, Variables } from "./model.js";

/**
 * Formulários do processo: ficam na configuração da etapa (início ou tarefa), então são versionados junto com o
 * desenho. O valor de cada campo vive em `data.<chave>`; a mesma chave em outra etapa é o mesmo dado, para corrigir.
 */
export const FIELD_TYPES = ["text", "textarea", "number", "money", "date", "select", "multiselect", "boolean", "person", "client", "record", "file", "table", "info"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];
export const FIELD_FORMATS = ["email", "url", "phone", "cpf", "cnpj"] as const;
export const COLUMN_TYPES = ["text", "number", "money", "date", "select"] as const;
export const MAX_ROWS = 100;
export const MAX_FILES = 10;

export const fieldKey = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/).refine((k) => k !== "constructor" && k !== "prototype");
const key = fieldKey;
const label = z.string().trim().min(1).max(160);
const options = z.array(z.string().trim().min(1).max(120)).min(1).max(100).refine((o) => new Set(o).size === o.length, { message: "duplicate_option" });
const range = { min: z.number().optional(), max: z.number().optional() };
const inRange = (f: { min?: number; max?: number }) => f.min === undefined || f.max === undefined || f.min <= f.max;
const base = { key, label, help: z.string().trim().max(500).optional(), required: z.boolean().optional() };

const columnSchema = z.strictObject({ key, label, type: z.enum(COLUMN_TYPES), required: z.boolean().optional(), options: options.optional() })
  .refine((c) => (c.type === "select") === !!c.options, { message: "options", path: ["options"] });
export type FormColumn = z.output<typeof columnSchema>;

export const fieldSchema = z.discriminatedUnion("type", [
  z.strictObject({ ...base, type: z.literal("text"), format: z.enum(FIELD_FORMATS).optional() }),
  z.strictObject({ ...base, type: z.literal("textarea") }),
  z.strictObject({ ...base, type: z.literal("number"), ...range }).refine(inRange, { message: "range", path: ["max"] }),
  z.strictObject({ ...base, type: z.literal("money"), ...range }).refine(inRange, { message: "range", path: ["max"] }),
  z.strictObject({ ...base, type: z.literal("date") }),
  z.strictObject({ ...base, type: z.literal("select"), options }),
  z.strictObject({ ...base, type: z.literal("multiselect"), options }),
  z.strictObject({ ...base, type: z.literal("boolean") }),
  z.strictObject({ ...base, type: z.literal("person") }),
  z.strictObject({ ...base, type: z.literal("client") }),
  /** Escolhe um registro de um cadastro (formulário que guarda os preenchimentos). */
  z.strictObject({ ...base, type: z.literal("record"), formId: z.uuid() }),
  z.strictObject({ ...base, type: z.literal("file") }),
  z.strictObject({ ...base, type: z.literal("table"), columns: z.array(columnSchema).min(1).max(8).refine((c) => new Set(c.map((x) => x.key)).size === c.length, { message: "duplicate_key" }) }),
  /** Texto de orientação no meio do formulário: não guarda valor. */
  z.strictObject({ key, label: z.string().trim().min(1).max(1000), type: z.literal("info") }),
]);
export type FormField = z.output<typeof fieldSchema>;
export const formSchema = z.array(fieldSchema).max(60).refine((f) => new Set(f.map((x) => x.key)).size === f.length, { message: "duplicate_key" });

export interface FieldError { field: string; code: "required" | "invalid" | "min" | "max" | "too_long" | "unknown"; detail?: string | number }
type Value = string | number | boolean | string[] | Record<string, unknown>[] | null;

const digits = (s: string) => s.replace(/\D/g, "");
const mod11 = (sum: number) => { const r = sum % 11; return r < 2 ? 0 : 11 - r; };
function validCpf(s: string) {
  const d = digits(s);
  if (d.length !== 11 || /^(\d)\1+$/.test(d)) return false;
  const dv = (n: number) => mod11([...d.slice(0, n)].reduce((a, c, i) => a + Number(c) * (n + 1 - i), 0));
  return dv(9) === Number(d[9]) && dv(10) === Number(d[10]);
}
/** Aceita o CNPJ com letras: cada caractere vale o código ASCII menos 48. */
function validCnpj(s: string) {
  const c = s.toUpperCase().replace(/[.\-/\s]/g, "");
  if (!/^[0-9A-Z]{12}\d{2}$/.test(c) || /^(.)\1+$/.test(c)) return false;
  const dv = (n: number) => mod11([...c.slice(0, n)].reduceRight((a, ch, i) => a + (ch.charCodeAt(0) - 48) * (2 + ((n - 1 - i) % 8)), 0));
  return dv(12) === Number(c[12]) && dv(13) === Number(c[13]);
}
const FORMATS: Record<(typeof FIELD_FORMATS)[number], (s: string) => boolean> = {
  email: (s) => z.email().safeParse(s).success,
  url: (s) => { try { return ["http:", "https:"].includes(new URL(s).protocol); } catch { return false; } },
  phone: (s) => /^\+?[\d\s().-]+$/.test(s) && digits(s).length >= 8 && digits(s).length <= 15,
  cpf: validCpf, cnpj: validCnpj,
};
const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);

/** Valor de um campo simples: devolve o valor limpo (null = vazio) ou o problema. */
function scalar(f: { type: string; format?: string; options?: string[]; min?: number; max?: number }, v: unknown): { value: Value } | { error: Omit<FieldError, "field"> } {
  if (v === undefined || v === null || v === "") return { value: null };
  const bad = { error: { code: "invalid" as const } };
  if (f.type === "number" || f.type === "money") {
    if (typeof v !== "number" || !Number.isFinite(v) || Math.abs(v) > 1e12) return bad;
    const n = f.type === "money" ? Math.round((v + Number.EPSILON) * 100) / 100 : v;
    if (f.min !== undefined && n < f.min) return { error: { code: "min", detail: f.min } };
    if (f.max !== undefined && n > f.max) return { error: { code: "max", detail: f.max } };
    return { value: n };
  }
  if (typeof v !== "string") return bad;
  const s = v.trim();
  if (!s) return { value: null };
  const limit = f.type === "textarea" ? 5000 : 300;
  if (s.length > limit) return { error: { code: "too_long", detail: limit } };
  if (f.type === "date" && !isDate(s)) return bad;
  if (f.type === "select" && !f.options!.includes(s)) return bad;
  if (f.format && !FORMATS[f.format as "email"](s)) return bad;
  return { value: s };
}

/**
 * Confere o que veio contra o formulário. Campo que não existe no formulário é recusado, para a pessoa não achar que
 * gravou. Pessoa, empresa e arquivo saem como id: quem chama confere se existem e troca pelo registro com o nome.
 */
export function validateForm(form: FormField[], input: Record<string, unknown>, opts: { required?: boolean } = {}): { data: Record<string, Value>; errors: FieldError[] } {
  const needed = opts.required ?? true;
  const data: Record<string, Value> = {};
  const errors: FieldError[] = [];
  const known = new Set(form.filter((f) => f.type !== "info").map((f) => f.key));
  for (const k of Object.keys(input)) if (!known.has(k)) errors.push({ field: k.slice(0, 80), code: "unknown" });
  for (const f of form) {
    if (f.type === "info") continue;
    const v = Object.hasOwn(input, f.key) ? input[f.key] : undefined;
    let value: Value = null;
    if (f.type === "boolean") {
      if (v !== undefined && v !== null && typeof v !== "boolean") { errors.push({ field: f.key, code: "invalid" }); continue; }
      value = v === true;
      if (needed && f.required && !value) errors.push({ field: f.key, code: "required" });
    } else if (f.type === "multiselect") {
      if (v !== undefined && v !== null && !(Array.isArray(v) && v.every((x) => typeof x === "string" && f.options.includes(x)))) { errors.push({ field: f.key, code: "invalid" }); continue; }
      value = f.options.filter((o) => (v as string[] | null | undefined)?.includes(o));
      if (needed && f.required && !value.length) errors.push({ field: f.key, code: "required" });
    } else if (f.type === "file") {
      const refs = Array.isArray(v) ? v.map((x) => (x && typeof x === "object" ? (x as { id?: unknown }).id : x)) : v ?? [];
      if (!Array.isArray(refs) || !refs.every((x) => z.uuid().safeParse(x).success)) { errors.push({ field: f.key, code: "invalid" }); continue; }
      value = [...new Set(refs as string[])];
      if (value.length > MAX_FILES) { errors.push({ field: f.key, code: "max", detail: MAX_FILES }); continue; }
      if (needed && f.required && !value.length) errors.push({ field: f.key, code: "required" });
    } else if (f.type === "table") {
      if (v !== undefined && v !== null && !Array.isArray(v)) { errors.push({ field: f.key, code: "invalid" }); continue; }
      const rows = (v ?? []) as unknown[];
      if (rows.length > MAX_ROWS) { errors.push({ field: f.key, code: "max", detail: MAX_ROWS }); continue; }
      const out: Record<string, unknown>[] = [];
      for (const [i, row] of rows.entries()) {
        if (!row || typeof row !== "object" || Array.isArray(row)) { errors.push({ field: `${f.key}.${i}`, code: "invalid" }); continue; }
        for (const k of Object.keys(row)) if (!f.columns.some((c) => c.key === k)) errors.push({ field: `${f.key}.${i}.${k.slice(0, 80)}`, code: "unknown" });
        const cells: Record<string, unknown> = {};
        for (const c of f.columns) {
          const r = scalar(c, (row as Record<string, unknown>)[c.key]);
          if ("error" in r) errors.push({ field: `${f.key}.${i}.${c.key}`, ...r.error });
          else { cells[c.key] = r.value; if (needed && c.required && r.value === null) errors.push({ field: `${f.key}.${i}.${c.key}`, code: "required" }); }
        }
        out.push(cells);
      }
      value = out;
      if (needed && f.required && !out.length) errors.push({ field: f.key, code: "required" });
    } else {
      const uuid = f.type === "person" || f.type === "client" || f.type === "record";
      const r = scalar(f, uuid && v && typeof v === "object" ? (v as { id?: unknown }).id : v);
      if ("error" in r || (uuid && r.value !== null && !z.uuid().safeParse(r.value).success)) { errors.push({ field: f.key, ...("error" in r ? r.error : { code: "invalid" as const }) }); continue; }
      value = r.value;
      if (needed && f.required && value === null) errors.push({ field: f.key, code: "required" });
    }
    data[f.key] = value;
  }
  return { data, errors };
}

/** Soma das colunas de valor de cada tabela: totals.<tabela>.<coluna>, para decidir pelo total de um pedido. */
export function formTotals(form: FormField[], data: Record<string, unknown>): Record<string, Record<string, number>> {
  return Object.fromEntries(form.flatMap((f) => (f.type !== "table" ? [] : [[f.key, Object.fromEntries(f.columns.filter((c) => c.type === "money")
    .map((c) => [c.key, Math.round(((data[f.key] as Record<string, number | null>[] | null) ?? []).reduce((a, r) => a + Math.round((r[c.key] ?? 0) * 100), 0)) / 100]))]])));
}

/** Junta o que uma etapa preencheu aos dados do caso. */
export function mergeForm(vars: Variables, form: FormField[], data: Record<string, unknown>): Variables {
  return { data: { ...(vars.data as object | undefined), ...data }, totals: { ...(vars.totals as object | undefined), ...formTotals(form, data) } };
}

export const formOf = (node: { config?: Record<string, unknown> } | undefined) => ((node?.config?.form as FormField[] | undefined) ?? []);

/** Todos os campos do processo na ordem em que aparecem no desenho, uma vez cada. */
export function processFields(model: ProcessModel): FormField[] {
  const out = new Map<string, FormField>();
  const seen = new Set<string>();
  const queue = [model.startId];
  for (let id = queue.shift(); id; id = queue.shift()) {
    if (seen.has(id)) continue;
    seen.add(id);
    const n = model.nodes[id]!;
    for (const f of formOf(n)) if (f.type !== "info" && !out.has(f.key)) out.set(f.key, f);
    queue.push(...n.outgoing.map((x) => model.flows[x]!.target));
  }
  return [...out.values()];
}

export const sameShape = (a: FormField, b: FormField) => shape(a) === shape(b);
const shape = (f: FormField) => (f.type === "table" ? `table:${f.columns.map((c) => `${c.key}:${c.type}`).join()}` : f.type === "record" ? `record:${f.formId}` : f.type);
/** Fora de textos entre aspas, o que uma condição lê dos dados do caso. */
const refsIn = (src: string) => [...src.replace(/"[^"]*"|'[^']*'/g, "").matchAll(/\b(data|totals)\.([A-Za-z_]\w*)(?:\.([A-Za-z_]\w*))?/g)];

/** Mesma chave com tipos diferentes, ou condição e texto que citam campo que não existe no processo. */
export function checkForms(model: ProcessModel): FlowIssue[] {
  const issues: FlowIssue[] = [];
  const fields = new Map<string, FormField>();
  for (const n of Object.values(model.nodes)) for (const f of formOf(n)) {
    if (f.type === "info") continue;
    const first = fields.get(f.key);
    if (first && shape(first) !== shape(f)) issues.push({ code: "field_conflict", nodeId: n.id, detail: f.label });
    else fields.set(f.key, f);
  }
  const check = (nodeId: string, src: string) => {
    for (const [path, root, key, col] of refsIn(src)) {
      const f = fields.get(key!);
      if (!f || (root === "totals" && !(f.type === "table" && f.columns.some((c) => c.key === col && c.type === "money")))) { issues.push({ code: "unknown_field", nodeId, detail: path }); return; }
    }
  };
  for (const f of Object.values(model.flows)) if (f.condition) check(f.id, f.condition);
  for (const n of Object.values(model.nodes)) for (const [k, v] of Object.entries(n.config ?? {})) {
    if (typeof v === "string") for (const m of v.matchAll(/\{\{([^}]*)\}\}/g)) check(n.id, m[1]!);
    if (k === "condition" && typeof v === "string") check(n.id, v);
  }
  return issues;
}
