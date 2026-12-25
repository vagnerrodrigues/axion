"use client";

import {
  AlignLeft, ArrowDown, ArrowUp, Building2, BookMarked, Calendar, CircleDollarSign, Copy, GripVertical, Hash, Info, ListChecks, Paperclip, Plus, SquareCheck, SquareChevronDown, Table2, Trash2, Type, UserRound, X, type LucideIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, type DragEvent } from "react";
import { fieldCls, iconBtn, primaryBtn, secondaryBtn } from "@/components/desk/ticket/parts";
import type { FormRow } from "@/lib/forms";
import { COLUMN_TYPES, FIELD_FORMATS, FIELD_TYPES, fieldProblem, isRef, outcomeKey, tidyField, type FieldType, type FormColumn, type FormField } from "@/lib/flow-editor";
import { Check, Field, Select } from "../editor/fields";
import { useResource } from "../common";
import { FieldInput } from "./FormFields";

const ICON: Record<FieldType, LucideIcon> = {
  text: Type, textarea: AlignLeft, number: Hash, money: CircleDollarSign, date: Calendar, select: SquareChevronDown, multiselect: ListChecks, boolean: SquareCheck, person: UserRound, client: Building2, record: BookMarked, file: Paperclip, table: Table2, info: Info,
};
/** Campos de outra etapa que este formulário pode mostrar para corrigir. */
export interface StepForm { id: string; name: string; fields: FormField[] }
type Drag = { type: FieldType } | { field: FormField } | { index: number };
/** `fresh`: criado agora, então a chave ainda acompanha o rótulo. Depois de salvo ela não muda, porque condições a citam. */
type Draft = FormField & { fresh?: boolean };

/** Editor de formulário em tela cheia: tipos à esquerda, o formulário no meio, o campo selecionado à direita. */
export function FormDesigner({ title, initial, others, onSave, onClose }: { title: string; initial: FormField[]; others: StepForm[]; onSave: (f: FormField[]) => void; onClose: () => void }) {
  const t = useTranslations("flow.designer");
  const box = useRef<HTMLDialogElement>(null);
  const [fields, setFields] = useState<Draft[]>(initial);
  const [sel, setSel] = useState<string | null>(initial[0]?.key ?? null);
  const [over, setOver] = useState<number | null>(null);
  const drag = useRef<Drag | null>(null);
  const dirty = JSON.stringify(fields.map(tidyField)) !== JSON.stringify(initial.map(tidyField));
  const invalid = fields.find((f) => fieldProblem(f));
  const elsewhere = others.map((o) => ({ ...o, fields: o.fields.filter((f) => f.type !== "info") })).filter((o) => o.fields.length);
  const taken = [...fields.map((f) => f.key), ...elsewhere.flatMap((o) => o.fields.map((f) => f.key))];
  const at = fields.findIndex((f) => f.key === sel);
  const current = fields[at];

  useEffect(() => { const d = box.current; d?.showModal(); return () => d?.close(); }, []);
  const close = () => { if (!dirty || confirm(t("discard"))) onClose(); };

  function add(d: Drag, index = at < 0 ? fields.length : at + 1) {
    if ("index" in d) {
      setFields((x) => { const next = x.filter((_, i) => i !== d.index); next.splice(index > d.index ? index - 1 : index, 0, x[d.index]!); return next; });
      return;
    }
    if ("field" in d) {
      if (fields.some((f) => f.key === d.field.key)) return setSel(d.field.key);
      setFields((x) => x.toSpliced(index, 0, structuredClone(d.field))); setSel(d.field.key);
      return;
    }
    const label = t(d.type === "info" ? "newInfo" : `types.${d.type}`);
    const f: Draft = { key: outcomeKey(label, taken, "campo"), label, type: d.type, fresh: true,
      ...(d.type === "select" || d.type === "multiselect" ? { options: [1, 2].map((n) => t("option", { n })) } : {}),
      ...(d.type === "table" ? { columns: [{ key: "descricao", label: t("columnDescription"), type: "text" as const, required: true }, { key: "valor", label: t("columnAmount"), type: "money" as const }] } : {}) };
    setFields((x) => x.toSpliced(index, 0, f)); setSel(f.key);
  }
  function change(patch: Partial<Draft>) {
    const next = { ...current!, ...patch };
    if (next.fresh && patch.label !== undefined) next.key = outcomeKey(patch.label, taken.filter((k) => k !== current!.key), "campo");
    setFields((x) => x.map((f, i) => (i === at ? next : f))); setSel(next.key);
  }
  const start = (d: Drag) => (e: DragEvent) => { drag.current = d; e.dataTransfer.effectAllowed = "copyMove"; e.dataTransfer.setData("text/plain", ""); };
  const end = () => { drag.current = null; setOver(null); };
  const hover = (i: number) => (e: DragEvent) => {
    if (!drag.current) return;
    e.preventDefault(); e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    setOver(e.clientY > r.top + r.height / 2 ? i + 1 : i);
  };
  const drop = (e: DragEvent) => { e.preventDefault(); if (drag.current) add(drag.current, over ?? fields.length); end(); };
  const move = (i: number, to: number) => { setFields((x) => { const next = [...x]; [next[i], next[to]] = [next[to]!, next[i]!]; return next; }); };

  return (
    <dialog ref={box} aria-label={title} onCancel={(e) => { e.preventDefault(); close(); }} onKeyDown={(e) => e.stopPropagation()}
      className="m-auto h-[min(92dvh,900px)] max-h-none w-[min(96vw,1240px)] max-w-none overflow-hidden rounded-ax-xl border border-ax-border bg-ax-surface p-0 text-ax-text shadow-ax-pop backdrop:bg-black/60">
      <div className="flex h-full flex-col">
        <header className="flex flex-none items-center gap-3 border-b border-ax-border px-5 py-3">
          <div className="min-w-0"><h2 className="truncate font-semibold">{title}</h2><p className="text-xs text-ax-muted">{t("lead")}</p></div>
          <div className="ml-auto flex items-center gap-2">
            {invalid && <span role="status" className="hidden text-xs text-ax-warning sm:inline">{t("fixField", { name: invalid.label || t("noLabel") })}</span>}
            <button type="button" className={primaryBtn} disabled={!!invalid} onClick={() => { onSave(fields.map(tidyField)); onClose(); }}>{t("apply")}</button>
            <button type="button" className={iconBtn} aria-label={t("close")} title={t("close")} onClick={close}><X aria-hidden className="size-4" /></button>
          </div>
        </header>
        <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)_minmax(0,40%)] lg:grid-cols-[220px_minmax(0,1fr)_300px] lg:grid-rows-1">
          <aside aria-label={t("palette")} className="flex gap-4 overflow-auto border-b border-ax-border p-3 lg:flex-col lg:border-b-0 lg:border-r">
            <section className="flex-none"><h3 className="mb-1.5 text-xs font-medium text-ax-muted">{t("newField")}</h3>
              <ul className="flex gap-1.5 lg:grid lg:grid-cols-1">{FIELD_TYPES.map((k) => { const I = ICON[k]; return (
                <li key={k}><button type="button" draggable data-type={k} onDragStart={start({ type: k })} onDragEnd={end} onClick={() => add({ type: k })} className={paletteCls}><I aria-hidden className="size-4 flex-none text-ax-accent" />{t(`types.${k}`)}</button></li>); })}</ul></section>
            {elsewhere.map((o) => (
              <section key={o.id} className="min-w-0 flex-none"><h3 className="text-xs font-medium text-ax-muted">{t("fromStep", { name: o.name })}</h3>
                <button type="button" className="mb-1.5 text-xs text-ax-accent hover:underline" onClick={() => { const fresh = o.fields.filter((f) => !fields.some((x) => x.key === f.key)); setFields((x) => [...x, ...structuredClone(fresh)]); if (fresh[0]) setSel(fresh[0].key); }}>{t("useAll")}</button>
                <ul className="flex gap-1.5 lg:grid lg:grid-cols-1">{o.fields.map((f) => { const I = ICON[f.type]; return (
                  <li key={f.key}><button type="button" draggable disabled={fields.some((x) => x.key === f.key)} title={t("reuseHint")} onDragStart={start({ field: f })} onDragEnd={end} onClick={() => add({ field: f })} className={paletteCls}><I aria-hidden className="size-4 flex-none text-ax-info" /><span className="truncate">{f.label}</span></button></li>); })}</ul></section>
            ))}
          </aside>
          <section aria-label={t("preview")} className="overflow-y-auto bg-ax-bg p-4 sm:p-6" onDragOver={(e) => { if (drag.current) { e.preventDefault(); setOver(fields.length); } }} onDrop={drop}>
            {!fields.length && <p className={`grid min-h-48 place-items-center rounded-ax-lg border border-dashed p-6 text-center text-sm text-ax-muted ${over !== null ? "border-ax-accent" : "border-ax-border"}`}>{t("empty")}</p>}
            <ol className="mx-auto grid max-w-2xl">
              {fields.map((f, i) => (
                <li key={f.key} onDragOver={hover(i)} className="relative py-1">
                  {over === i && <Line />}
                  <div className={`group relative rounded-ax border bg-ax-surface p-4 pl-9 transition-colors ${f.key === sel ? "border-ax-accent" : "border-ax-border hover:border-ax-border-strong"}`}>
                    {/* O cartão inteiro seleciona; os controles ficam acima dele. */}
                    <button type="button" aria-label={t("select", { name: f.label })} aria-pressed={f.key === sel} draggable onDragStart={start({ index: i })} onDragEnd={end} onClick={() => setSel(f.key)} className="absolute inset-0 z-10 cursor-grab rounded-ax active:cursor-grabbing" />
                    <GripVertical aria-hidden className="absolute left-2.5 top-4 size-4 text-ax-subtle" />
                    <div inert className="pointer-events-none"><FieldInput f={f} value={f.type === "table" ? [{}] : null} set={() => {}} errors={new Map()} currency="" disabled /></div>
                    <div className={`absolute right-2 top-2 z-20 flex rounded-ax-sm bg-ax-surface ${f.key === sel ? "" : "opacity-0 focus-within:opacity-100 group-hover:opacity-100"}`}>
                      <button type="button" className={iconBtn} disabled={!i} aria-label={t("up")} title={t("up")} onClick={() => move(i, i - 1)}><ArrowUp aria-hidden className="size-4" /></button>
                      <button type="button" className={iconBtn} disabled={i === fields.length - 1} aria-label={t("down")} title={t("down")} onClick={() => move(i, i + 1)}><ArrowDown aria-hidden className="size-4" /></button>
                      <button type="button" className={iconBtn} aria-label={t("duplicate")} title={t("duplicate")} onClick={() => { const key = outcomeKey(f.label, taken, "campo"); setFields((x) => x.toSpliced(i + 1, 0, { ...structuredClone(f), key, fresh: true })); setSel(key); }}><Copy aria-hidden className="size-4" /></button>
                      <button type="button" className={iconBtn} aria-label={t("remove")} title={t("remove")} onClick={() => { setFields((x) => x.filter((_, n) => n !== i)); if (sel === f.key) setSel(fields[i + 1]?.key ?? fields[i - 1]?.key ?? null); }}><Trash2 aria-hidden className="size-4" /></button>
                    </div>
                  </div>
                  {over === i + 1 && i === fields.length - 1 && <Line bottom />}
                </li>
              ))}
            </ol>
          </section>
          <aside aria-label={t("properties")} className="overflow-y-auto border-t border-ax-border p-4 lg:border-l lg:border-t-0">
            {current ? <FieldForm key={current.fresh ? at : current.key} f={current} change={change} /> : <p className="text-sm text-ax-muted">{t("pickField")}</p>}
          </aside>
        </div>
      </div>
    </dialog>
  );
}
const paletteCls = "flex w-full cursor-grab items-center gap-2.5 whitespace-nowrap rounded-ax-sm border border-ax-border bg-ax-bg px-2.5 py-1.5 text-left text-sm transition-colors hover:border-ax-accent/60 active:cursor-grabbing disabled:cursor-default disabled:opacity-40 disabled:hover:border-ax-border";
const Line = ({ bottom }: { bottom?: boolean }) => <span aria-hidden className={`absolute inset-x-0 z-30 h-0.5 rounded-full bg-ax-accent ${bottom ? "bottom-0" : "top-0"}`} />;

function FieldForm({ f, change }: { f: Draft; change: (p: Partial<Draft>) => void }) {
  const t = useTranslations("flow.designer");
  const problem = fieldProblem(f);
  const num = (k: "min" | "max") => <Field label={t(k)}><input type="number" step="any" className={fieldCls} defaultValue={f[k] ?? ""} onChange={(e) => change({ [k]: Number.isNaN(e.target.valueAsNumber) ? undefined : e.target.valueAsNumber })} /></Field>;
  return (
    <div className="grid gap-4">
      <h3 className="font-semibold">{t(`types.${f.type}`)}</h3>
      {problem && <p role="status" className="rounded-ax-sm border border-ax-warning/40 bg-ax-warning/10 px-3 py-2 text-sm">{t(`problems.${problem}`)}</p>}
      {f.type === "info"
        ? <Field label={t("infoText")}><textarea className={`${fieldCls} min-h-28`} maxLength={1000} value={f.label} onChange={(e) => change({ label: e.target.value })} /></Field>
        : <Field label={t("label")}><input className={fieldCls} maxLength={160} value={f.label} onChange={(e) => change({ label: e.target.value })} /></Field>}
      {f.type !== "info" && <>
        <Check label={t(f.type === "boolean" ? "mustCheck" : "required")} checked={!!f.required} onChange={(v) => change({ required: v })} />
        {f.type === "text" && <Select label={t("format")} empty={t("anyText")} value={f.format ?? ""} options={FIELD_FORMATS.map((k) => ({ value: k, label: t(`formats.${k}`) }))} onChange={(v) => change({ format: (v || undefined) as FormField["format"] })} />}
        {(f.type === "number" || f.type === "money") && <div className="grid grid-cols-2 gap-3">{num("min")}{num("max")}</div>}
        {(f.type === "select" || f.type === "multiselect") && <Options value={f.options ?? []} onChange={(options) => change({ options })} />}
        {f.type === "record" && <Registry value={f.formId} onChange={(formId) => change({ formId })} />}
        {f.type === "table" && <Columns value={f.columns ?? []} onChange={(columns) => change({ columns })} />}
        <Field label={t("help")}><textarea className={`${fieldCls} min-h-16`} maxLength={500} value={f.help ?? ""} onChange={(e) => change({ help: e.target.value })} /></Field>
        <p className="text-xs text-ax-muted">{t("keyHint")} <code className="break-all">{`{{data.${f.key}${isRef(f) ? ".name" : ""}}}`}</code></p>
      </>}
    </div>
  );
}

/** De qual cadastro a pessoa escolhe. */
function Registry({ value, onChange }: { value?: string; onChange: (id: string) => void }) {
  const t = useTranslations("flow.designer");
  const te = useTranslations("flow.editor");
  const { data } = useResource<FormRow[]>("forms");
  const options = (data ?? []).filter((x) => x.status === "active" && x.keepRecords).map((x) => ({ value: x.id, label: x.name }));
  if (!data) return null;
  return <Select label={t("registry")} hint={options.length ? undefined : t("noRegistries")} empty={value ? undefined : te("choose")} options={options} value={value ?? ""} onChange={onChange} />;
}

/** Uma opção por linha: dá para colar uma lista pronta. */
function Options({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const t = useTranslations("flow.designer");
  return <Field label={t("options")} hint={t("optionsHint")}><textarea className={`${fieldCls} min-h-28`} value={value.join("\n")} onChange={(e) => onChange(e.target.value.split("\n").slice(0, 100).map((x) => x.slice(0, 120)))} /></Field>;
}

function Columns({ value, onChange }: { value: FormColumn[]; onChange: (v: FormColumn[]) => void }) {
  const t = useTranslations("flow.designer");
  const edit = (i: number, p: Partial<FormColumn>) => onChange(value.map((c, n) => (n === i ? { ...c, ...p } : c)));
  return (
    <fieldset className="grid gap-2 text-sm"><legend className="mb-1 font-medium">{t("columns")}</legend>
      {value.map((c, i) => (
        <div key={c.key} className="grid gap-2 rounded-ax-sm border border-ax-border p-2.5">
          <div className="flex gap-1.5"><input className={fieldCls} aria-label={t("columnName", { n: i + 1 })} maxLength={160} value={c.label} onChange={(e) => edit(i, { label: e.target.value })} />
            <button type="button" className={iconBtn} disabled={value.length < 2} aria-label={t("removeColumn", { name: c.label })} title={t("removeColumn", { name: c.label })} onClick={() => onChange(value.filter((_, n) => n !== i))}><Trash2 aria-hidden className="size-4" /></button></div>
          <select className={fieldCls} aria-label={t("columnType", { name: c.label })} value={c.type} onChange={(e) => edit(i, { type: e.target.value as FormColumn["type"], options: e.target.value === "select" ? [t("option", { n: 1 })] : undefined })}>{COLUMN_TYPES.map((k) => <option key={k} value={k}>{t(`types.${k}`)}</option>)}</select>
          {c.type === "select" && <Options value={c.options ?? []} onChange={(options) => edit(i, { options })} />}
          <Check label={t("required")} checked={!!c.required} onChange={(v) => edit(i, { required: v })} />
        </div>
      ))}
      {value.length < 8 && <button type="button" className={`${secondaryBtn} justify-self-start px-2.5 py-1.5 text-xs`} onClick={() => { const label = t("newColumn", { n: value.length + 1 }); onChange([...value, { key: outcomeKey(label, value.map((c) => c.key), "coluna"), label, type: "text" }]); }}><Plus aria-hidden className="size-3.5" />{t("addColumn")}</button>}
      <p className="text-xs text-ax-muted">{t("columnsHint")}</p>
    </fieldset>
  );
}
