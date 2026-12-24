"use client";

import { Paperclip, Plus, Trash2 } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useId, useMemo, useState, type ReactNode } from "react";
import { fieldCls, iconBtn, secondaryBtn } from "@/components/desk/ticket/parts";
import { ApiError, type Client, type Person } from "@/lib/desk/api";
import { flowApi, type CaseData, type CaseFile, type FormError } from "@/lib/flow";
import type { FormColumn, FormField } from "@/lib/flow-editor";
import { useActionError, useResource } from "../common";

type Set = (key: string, value: unknown) => void;
type Row = Record<string, unknown>;

/** Valores do formulário e os erros que a API devolveu, por campo ("itens.0.valor"). */
export function useForm(fields: FormField[], initial: CaseData) {
  const [value, setValue] = useState<CaseData>(() => Object.fromEntries(fields.filter((f) => f.type !== "info").map((f) => [f.key,
    initial[f.key] ?? (f.type === "boolean" ? false : f.type === "multiselect" || f.type === "file" ? [] : f.type === "table" ? (f.required ? [{}] : []) : null)])));
  const [errors, setErrors] = useState<Map<string, FormError>>(new Map());
  const set: Set = (key, v) => {
    setValue((s) => ({ ...s, [key]: v }));
    setErrors((e) => (e.size ? new Map([...e].filter(([k]) => k !== key && !k.startsWith(`${key}.`))) : e));
  };
  /** true = o erro era do preenchimento e já está marcado nos campos. */
  function fail(e: unknown) {
    const list = e instanceof ApiError && e.code === "form_invalid" ? ((e.body as { errors?: FormError[] }).errors ?? []) : [];
    setErrors(new Map(list.map((x) => [x.field, x])));
    if (list.length) requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-form] :is([aria-invalid=true],[data-invalid])")?.focus());
    return list.length > 0;
  }
  return { value, set, errors, fail };
}

function useErrorText() {
  const t = useTranslations("flow.form.errors");
  return (e: FormError | undefined) => (e ? t(e.code, { detail: e.detail ?? "" }) : null);
}

/** Campos para preencher. `disabled` serve à prévia do editor. */
export function FormFields({ fields, value, set, errors, currency, disabled }: { fields: FormField[]; value: CaseData; set: Set; errors: Map<string, FormError>; currency: string; disabled?: boolean }) {
  return <div data-form className="grid gap-5">{fields.map((f) => <FieldInput key={f.key} f={f} value={value[f.key]} set={(v) => set(f.key, v)} errors={errors} currency={currency} disabled={disabled} />)}</div>;
}

export function FieldInput({ f, value, set, errors, currency, disabled }: { f: FormField; value: unknown; set: (v: unknown) => void; errors: Map<string, FormError>; currency: string; disabled?: boolean }) {
  const id = useId();
  const errorText = useErrorText();
  const t = useTranslations("flow.form");
  if (f.type === "info") return <p className="whitespace-pre-wrap rounded-ax-sm border-l-2 border-ax-accent bg-ax-bg px-3 py-2 text-sm text-ax-muted">{f.label}</p>;
  const error = errorText(errors.get(f.key));
  const describe = [f.help && `${id}-h`, error && `${id}-e`].filter(Boolean).join(" ") || undefined;
  const common = { id, disabled, "aria-invalid": !!error, "aria-describedby": describe, "aria-required": f.required };
  const star = f.required && <span aria-hidden className="text-ax-accent"> *</span>;
  const foot = <>{f.help && <p id={`${id}-h`} className="text-xs text-ax-muted">{f.help}</p>}{error && <p id={`${id}-e`} className="text-xs text-ax-danger">{error}</p>}</>;
  if (f.type === "boolean") return (
    <div className="grid gap-1 text-sm"><label className="flex items-start gap-2.5"><input {...common} type="checkbox" className="mt-0.5 size-4 accent-ax-accent" checked={value === true} onChange={(e) => set(e.target.checked)} /><span>{f.label}{star}</span></label>{foot}</div>
  );
  if (f.type === "multiselect" || f.type === "table" || f.type === "file") return (
    <fieldset className="grid min-w-0 gap-1.5 text-sm" disabled={disabled} aria-describedby={describe}>
      <legend className="mb-1.5 font-medium">{f.label}{star}</legend>
      {f.type === "file" ? <FileInput files={(value as CaseFile[] | null) ?? []} set={set} label={f.label} invalid={!!error} disabled={disabled} />
        : f.type === "table" ? <TableInput columns={f.columns ?? []} fieldKey={f.key} rows={(value as Row[] | null) ?? []} set={set} errors={errors} currency={currency} invalid={!!error} />
        : <div className="grid gap-1.5 sm:grid-cols-2">{f.options?.map((o, i) => <label key={o} className="flex items-center gap-2"><input type="checkbox" className="accent-ax-accent" aria-invalid={!!error && !i} checked={((value as string[] | null) ?? []).includes(o)}
          onChange={(e) => { const cur = (value as string[] | null) ?? []; set(e.target.checked ? [...cur, o] : cur.filter((x) => x !== o)); }} />{o}</label>)}</div>}
      {foot}
    </fieldset>
  );
  return (
    <div className="grid gap-1.5 text-sm">
      <label htmlFor={id} className="font-medium">{f.label}{star}</label>
      {f.type === "textarea" ? <textarea {...common} className={`${fieldCls} min-h-24`} maxLength={5000} value={(value as string | null) ?? ""} onChange={(e) => set(e.target.value)} />
        : f.type === "person" ? <PersonInput {...common} value={value} set={set} />
        : f.type === "client" ? <ClientInput {...common} value={value} set={set} />
        : <Scalar common={common} f={f} value={value} set={set} currency={currency} choose={t("choose")} />}
      {foot}
    </div>
  );
}

type Common = { id?: string; disabled?: boolean; "aria-invalid"?: boolean; "aria-describedby"?: string; "aria-required"?: boolean; "aria-label"?: string };
const INPUT_TYPE = { email: "email", url: "url", phone: "tel", cpf: "text", cnpj: "text" } as const;

/** Tipos simples, usados no campo e na célula da tabela. */
function Scalar({ common, f, value, set, currency, choose }: { common: Common; f: FormField | FormColumn; value: unknown; set: (v: unknown) => void; currency: string; choose: string }) {
  if (f.type === "select") return <select {...common} className={fieldCls} value={(value as string | null) ?? ""} onChange={(e) => set(e.target.value || null)}><option value="">{choose}</option>{f.options?.map((o) => <option key={o}>{o}</option>)}</select>;
  if (f.type === "number" || f.type === "money") {
    // Não controlado: reescrever o valor a cada tecla atrapalharia digitar "1," ou "-".
    const box = <input {...common} type="number" step={f.type === "money" ? "0.01" : "any"} inputMode="decimal" className={`${fieldCls} ${f.type === "money" ? "pl-12" : ""} tabular-nums`} defaultValue={typeof value === "number" ? value : ""} onChange={(e) => set(Number.isNaN(e.target.valueAsNumber) ? null : e.target.valueAsNumber)} onWheel={(e) => e.currentTarget.blur()} />;
    return f.type === "money" ? <span className="relative block"><span aria-hidden className="pointer-events-none absolute inset-y-0 left-3 grid place-items-center text-xs text-ax-muted">{currency}</span>{box}</span> : box;
  }
  const format = "format" in f ? f.format : undefined;
  return <input {...common} type={f.type === "date" ? "date" : format ? INPUT_TYPE[format] : "text"} className={fieldCls} maxLength={f.type === "date" ? undefined : 300} value={(value as string | null) ?? ""} onChange={(e) => set(e.target.value || null)} />;
}

const refId = (v: unknown) => (typeof v === "string" ? v : (v as { id?: string } | null)?.id ?? "");
function Ref({ options, value, set, ...common }: Common & { options: { id: string; name: string }[]; value: unknown; set: (v: unknown) => void }) {
  const t = useTranslations("flow.form");
  const cur = refId(value);
  return (
    <select {...common} className={fieldCls} value={cur} onChange={(e) => set(e.target.value || null)}><option value="">{t("choose")}</option>
      {cur && !options.some((o) => o.id === cur) && <option value={cur}>{(value as { name?: string }).name ?? "…"}</option>}
      {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>
  );
}
function PersonInput(p: Common & { value: unknown; set: (v: unknown) => void }) {
  const { data } = useResource<Person[]>("people");
  return <Ref {...p} options={(data ?? []).filter((x) => x.role !== "requester").map((x) => ({ id: x.identityId, name: x.name }))} />;
}
function ClientInput(p: Common & { value: unknown; set: (v: unknown) => void }) {
  const { data } = useResource<Client[]>("clients");
  return <Ref {...p} options={data ?? []} />;
}

const MAX_FILES = 10;
/** Cada arquivo sobe ao ser escolhido; o formulário leva só a referência. */
function FileInput({ files, set, label, invalid, disabled }: { files: CaseFile[]; set: (v: unknown) => void; label: string; invalid: boolean; disabled?: boolean }) {
  const t = useTranslations("flow.form");
  const errorText = useActionError();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  async function add(list: FileList | null) {
    if (!list?.length) return;
    setBusy(true); setFailed(null);
    const done: CaseFile[] = [];
    for (const f of [...list].slice(0, MAX_FILES - files.length)) {
      try { done.push(await flowApi.upload(f)); } catch (e) { setFailed(`${f.name}: ${errorText(e)}`); break; }
    }
    if (done.length) set([...files, ...done]);
    setBusy(false);
  }
  return (
    <div className="grid gap-2">
      {files.length > 0 && <ul className="grid gap-1.5">{files.map((f) => <li key={f.id} className="flex items-center gap-2 rounded-ax-sm border border-ax-border bg-ax-bg px-3 py-1.5"><FileLink f={f} />
        <button type="button" className={`${iconBtn} ml-auto`} aria-label={t("removeFile", { name: f.name })} title={t("removeFile", { name: f.name })} onClick={() => set(files.filter((x) => x.id !== f.id))}><Trash2 aria-hidden className="size-4" /></button></li>)}</ul>}
      {files.length < MAX_FILES && <label data-invalid={invalid || undefined} className={`${secondaryBtn} relative cursor-pointer justify-self-start px-2.5 py-1.5 text-xs focus-within:outline focus-within:outline-2 focus-within:outline-ax-accent`}>
        <Paperclip aria-hidden className="size-3.5" />{t(busy ? "uploading" : "addFile")}
        <input type="file" multiple disabled={busy || disabled} aria-label={`${label}: ${t("addFile")}`} aria-invalid={invalid} className="absolute inset-0 cursor-pointer opacity-0" onChange={(e) => { const l = e.target.files; void add(l).then(() => { e.target.value = ""; }); }} /></label>}
      <p role="status" className={failed ? "text-xs text-ax-danger" : "text-xs text-ax-muted"}>{failed ?? t("fileLimit")}</p>
    </div>
  );
}

function FileLink({ f }: { f: CaseFile }) {
  const format = useFormatter();
  const kb = f.size / 1024;
  return <a href={flowApi.fileUrl(f.id)} className="flex min-w-0 items-center gap-2 hover:text-ax-accent"><Paperclip aria-hidden className="size-3.5 flex-none text-ax-muted" /><span className="truncate">{f.name}</span>
    <span className="flex-none text-xs text-ax-muted">{format.number(kb < 1024 ? Math.max(1, Math.round(kb)) : kb / 1024, { style: "unit", unit: kb < 1024 ? "kilobyte" : "megabyte", maximumFractionDigits: 1 })}</span></a>;
}

/** Itens em linhas; no celular cada linha vira um cartão. */
function TableInput({ columns, fieldKey, rows, set, errors, currency, invalid }: { columns: FormColumn[]; fieldKey: string; rows: Row[]; set: (v: unknown) => void; errors: Map<string, FormError>; currency: string; invalid: boolean }) {
  const t = useTranslations("flow.form");
  const errorText = useErrorText();
  const money = useMoney(currency);
  // Identidade de cada linha: ao remover uma, as outras mantêm o que foi digitado.
  const [ids, setIds] = useState<number[]>(() => rows.map((_, i) => i));
  const edit = (i: number, k: string, v: unknown) => set(rows.map((r, n) => (n === i ? { ...r, [k]: v } : r)));
  const sums = columns.filter((c) => c.type === "money");
  const grid = { gridTemplateColumns: `${columns.map((c) => (c.type === "text" ? "minmax(0,2fr)" : "minmax(0,1fr)")).join(" ")} 2rem` };
  return (
    <div className="grid gap-2">
      {rows.length > 0 && <div aria-hidden className="hidden gap-2 text-xs text-ax-muted sm:grid" style={grid}>{columns.map((c) => <span key={c.key}>{c.label}{c.required && <span className="text-ax-accent"> *</span>}</span>)}</div>}
      {rows.map((r, i) => (
        <div key={ids[i] ?? i} role="group" aria-label={t("row", { n: i + 1 })} className="grid gap-2 rounded-ax border border-ax-border p-3 sm:items-start sm:border-0 sm:p-0 max-sm:!grid-cols-1" style={grid}>
          {columns.map((c) => {
            const err = errorText(errors.get(`${fieldKey}.${i}.${c.key}`));
            return (
              <div key={c.key} className="grid min-w-0 gap-1"><span aria-hidden className="text-xs text-ax-muted sm:hidden">{c.label}{c.required && " *"}</span>
                <Scalar common={{ "aria-label": `${c.label}, ${t("row", { n: i + 1 })}`, "aria-invalid": !!err }} f={c} value={r[c.key]} set={(v) => edit(i, c.key, v)} currency={currency} choose={t("choose")} />
                {err && <span className="text-xs text-ax-danger">{err}</span>}</div>
            );
          })}
          <button type="button" className={`${iconBtn} max-sm:justify-self-end`} aria-label={t("removeRow", { n: i + 1 })} title={t("removeRow", { n: i + 1 })} onClick={() => { set(rows.filter((_, n) => n !== i)); setIds((x) => x.filter((_, n) => n !== i)); }}><Trash2 aria-hidden className="size-4" /></button>
        </div>
      ))}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button type="button" data-invalid={invalid || undefined} disabled={rows.length >= 100} className={`${secondaryBtn} px-2.5 py-1.5 text-xs`} onClick={() => { set([...rows, {}]); setIds((x) => [...x, Math.max(-1, ...x) + 1]); }}><Plus aria-hidden className="size-3.5" />{t("addRow")}</button>
        {rows.length > 0 && sums.map((c) => <p key={c.key} className="text-ax-muted">{t("total", { name: c.label })} <strong className="font-semibold tabular-nums text-ax-text">{money(rows.reduce((a, r) => a + (typeof r[c.key] === "number" ? (r[c.key] as number) : 0), 0))}</strong></p>)}
      </div>
    </div>
  );
}

export function useMoney(currency: string) {
  const format = useFormatter();
  return (n: number) => format.number(n, currency ? { style: "currency", currency } : { minimumFractionDigits: 2 });
}

/** Dados já preenchidos do caso, só para ler. */
export function DataView({ fields, data, currency }: { fields: FormField[]; data: CaseData; currency: string }) {
  const t = useTranslations("flow.form");
  const format = useFormatter();
  const money = useMoney(currency);
  const show = useMemo(() => fields.filter((f) => { const v = data[f.key]; return f.type !== "info" && v !== null && v !== undefined && v !== "" && !(Array.isArray(v) && !v.length); }), [fields, data]);
  const text = (type: string, v: unknown): ReactNode => {
    if (v === null || v === undefined || v === "") return "—";
    if (type === "money") return money(v as number);
    if (type === "number") return format.number(v as number, { maximumFractionDigits: 6 });
    if (type === "date") return format.dateTime(new Date(`${v as string}T00:00:00Z`), { dateStyle: "short", timeZone: "UTC" });
    if (type === "boolean") return t(v ? "yes" : "no");
    if (type === "multiselect") return (v as string[]).join(", ");
    if (type === "person" || type === "client") return (v as { name?: string }).name ?? "—";
    return String(v);
  };
  if (!show.length) return <p className="text-sm text-ax-muted">{t("noData")}</p>;
  return (
    <dl className="grid gap-4 text-sm">
      {show.map((f) => (
        <div key={f.key} className="min-w-0"><dt className="text-xs text-ax-muted">{f.label}</dt>
          <dd className="mt-0.5 whitespace-pre-wrap break-words">{f.type === "file" ? <ul className="grid gap-1">{(data[f.key] as CaseFile[]).map((x) => <li key={x.id}><FileLink f={x} /></li>)}</ul> : f.type === "table" ? <RowsView f={f} rows={data[f.key] as Row[]} text={text} /> : text(f.type, data[f.key])}</dd></div>
      ))}
    </dl>
  );
}

function RowsView({ f, rows, text }: { f: FormField; rows: Row[]; text: (type: string, v: unknown) => ReactNode }) {
  const t = useTranslations("flow.form");
  const cols = f.columns ?? [];
  const sum = (k: string) => rows.reduce((a, r) => a + Math.round(((r[k] as number | null) ?? 0) * 100), 0) / 100;
  const right = (c: FormColumn) => (c.type === "money" || c.type === "number" ? "text-right tabular-nums" : "text-left");
  return (
    <div className="mt-1 overflow-x-auto whitespace-normal rounded-ax-sm border border-ax-border">
      <table className="w-full text-sm">
        <thead><tr className="border-b border-ax-border text-xs text-ax-muted">{cols.map((c) => <th key={c.key} scope="col" className={`px-3 py-2 font-medium ${right(c)}`}>{c.label}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i} className="border-b border-ax-border last:border-0">{cols.map((c) => <td key={c.key} className={`px-3 py-2 ${right(c)}`}>{text(c.type, r[c.key])}</td>)}</tr>)}</tbody>
        {rows.length > 1 && cols.some((c) => c.type === "money") && <tfoot><tr className="border-t border-ax-border font-semibold">{cols.map((c, i) => <td key={c.key} className={`px-3 py-2 ${right(c)}`}>{c.type === "money" ? text("money", sum(c.key)) : i === 0 ? t("sum") : ""}</td>)}</tr></tfoot>}
      </table>
    </div>
  );
}
