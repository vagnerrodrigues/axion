"use client";

import { Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { createContext, use, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { fieldCls, iconBtn, Menu, secondaryBtn } from "@/components/desk/ticket/parts";
import { formatCondition, fromIso, parseCondition, RECEIVED, TOKENS, OPS, toIso, typedValue, type Clause, type Condition, type Op, type Unit } from "@/lib/flow-editor";

/** O fluxo começa por webhook: textos e condições podem usar o que chegou. */
export const FromWebhook = createContext(false);

/** Processo: dados do caso que podem entrar em textos, no lugar dos dados do chamado. */
export const CaseTokens = createContext<{ path: string; label: string }[] | null>(null);

export interface Option { value: string; label: string }

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <label className="grid gap-1 text-sm"><span className="font-medium">{label}</span>{children}{hint && <span className="text-xs text-ax-muted">{hint}</span>}</label>;
}

/** Texto que grava ao sair do campo (ou ao desmontar), para cada edição virar um passo só no desfazer. */
export function Text({ label, hint, value, onCommit, multiline, max = 160, tokens, placeholder }:
  { label: string; hint?: string; value: string; onCommit: (v: string) => void; multiline?: boolean; max?: number; tokens?: boolean; placeholder?: string }) {
  const t = useTranslations("flow.editor");
  const [v, setV] = useState(value);
  const [seen, setSeen] = useState(value);
  if (value !== seen) { setSeen(value); setV(value); }
  const received = use(FromWebhook);
  const caseTokens = use(CaseTokens);
  const input = useRef<HTMLTextAreaElement & HTMLInputElement>(null);
  const pending = useRef<(() => void) | null>(null);
  const flush = () => { const fn = pending.current; pending.current = null; fn?.(); };
  useEffect(() => () => { const fn = pending.current; pending.current = null; fn?.(); }, []);
  const change = (x: string) => { setV(x); pending.current = () => onCommit(x.trim()); };
  const props = { ref: input, className: `${fieldCls} ${multiline ? "min-h-24" : ""}`, value: v, maxLength: max, placeholder, onChange: (e: { target: { value: string } }) => change(e.target.value), onBlur: flush };
  function insert(token: string) {
    const at = input.current?.selectionStart ?? v.length;
    const head = v.slice(0, at);
    const next = `${head}${/\S$/.test(head) ? " " : ""}{{${token}}}${v.slice(input.current?.selectionEnd ?? at)}`.slice(0, max);
    change(next); flush();
  }
  return (
    <div className="grid gap-1">
      <Field label={label} hint={hint}>{multiline ? <textarea {...props} /> : <input {...props} />}</Field>
      {tokens && <Menu label={t("insert")} align="left" buttonClass="justify-self-start text-xs text-ax-accent hover:underline" trigger={t("insert")}
        items={[...(received ? [{ key: "received", label: t("received"), onSelect: () => insert(`${RECEIVED}${t("receivedField")}`) }] : []),
          ...(caseTokens ? caseTokens.map((k) => ({ key: k.path, label: k.label, onSelect: () => insert(k.path) })) : TOKENS.map((k) => ({ key: k, label: t(`tokens.${k}`), onSelect: () => insert(`ticket.${k}`) })))]} />}
    </div>
  );
}

export function Select({ label, hint, value, options, onChange, empty }: { label: string; hint?: string; value: string; options: Option[]; onChange: (v: string) => void; empty?: string }) {
  const t = useTranslations("flow.editor");
  return (
    <Field label={label} hint={hint}>
      <select className={fieldCls} value={value} onChange={(e) => onChange(e.target.value)}>
        {empty !== undefined && <option value="">{empty}</option>}
        {value && !options.some((o) => o.value === value) && <option value={value}>{t("gone")}</option>}
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </Field>
  );
}

/** Várias opções por caixas de marcar. Nenhuma marcada vale como "qualquer". */
export function Checks({ label, hint, value, options, onChange }: { label: string; hint?: string; value: string[]; options: Option[]; onChange: (v: string[]) => void }) {
  const t = useTranslations("flow.editor");
  const gone = value.filter((v) => !options.some((o) => o.value === v)).map((v) => ({ value: v, label: t("gone") }));
  if (!options.length && !gone.length) return null;
  return (
    <fieldset className="text-sm">
      <legend className="mb-1 font-medium">{label}</legend>
      <div className="max-h-44 space-y-1 overflow-y-auto">
        {[...gone, ...options].map((o) => (
          <label key={o.value} className="flex items-center gap-2"><input type="checkbox" className="accent-ax-accent" checked={value.includes(o.value)}
            onChange={(e) => onChange(e.target.checked ? [...value, o.value] : value.filter((x) => x !== o.value))} />{o.label}</label>
        ))}
      </div>
      {hint && <p className="mt-1 text-xs text-ax-muted">{hint}</p>}
    </fieldset>
  );
}

export function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-ax-accent" checked={checked} onChange={(e) => onChange(e.target.checked)} />{label}</label>;
}

/** Duração em número e unidade. Opcional: apagar o número tira o prazo. */
export function Duration({ label, hint, value, onChange, required }: { label: string; hint?: string; value: string | undefined; onChange: (iso: string | undefined) => void; required?: boolean }) {
  const t = useTranslations("flow.editor");
  const id = useId();
  const d = fromIso(value);
  const [unit, setUnit] = useState<Unit>(d?.unit ?? "H");
  const [n, setN] = useState(d ? String(d.n) : "");
  const [seen, setSeen] = useState(value);
  if (value !== seen) { setSeen(value); setN(d ? String(d.n) : ""); if (d) setUnit(d.unit); }
  const commit = (num: string, u: Unit) => {
    const x = Math.floor(Number(num));
    if (x > 0) { if (toIso(x, u) !== value) onChange(toIso(x, u)); }
    else if (required) setN(d ? String(d.n) : ""); else if (value) onChange(undefined);
  };
  return (
    <div className="grid gap-1 text-sm">
      <label htmlFor={id} className="font-medium">{label}</label>
      <div className="flex gap-2">
        <input id={id} className={fieldCls} type="number" min={1} max={999} value={n} onChange={(e) => setN(e.target.value)} onBlur={() => commit(n, unit)} />
        <select aria-label={t("unit")} className={fieldCls} value={unit} onChange={(e) => { const u = e.target.value as Unit; setUnit(u); commit(n, u); }}>
          {(["M", "H", "D"] as const).map((u) => <option key={u} value={u}>{t(`units.${u}`)}</option>)}
        </select>
      </div>
      {hint && <p className="text-xs text-ax-muted">{hint}</p>}
    </div>
  );
}

const OP_KEY = { "==": "eq", "!=": "ne", ">": "gt", ">=": "gte", "<": "lt", "<=": "lte" } as const;
/** O que uma condição pode comparar e com quais valores. */
export interface Source { path: string; label: string; values: { value: Clause["value"]; label: string }[]; input?: "text" | "number" | "date" }
const first = (s: Source): Clause => ({ path: s.path, op: s.input === "number" ? ">" : "==", value: s.input ? (s.input === "number" ? 0 : "") : s.values[0]!.value });

/** Condição por campos ("Prioridade é Crítica"). Expressão mais elaborada, vinda de fora, aparece como texto. */
export function ConditionField({ value, sources, onChange }: { value: string | undefined; sources: Source[]; onChange: (v: string | undefined) => void }) {
  const t = useTranslations("flow.editor.condition");
  const te = useTranslations("flow.editor");
  const received = use(FromWebhook);
  const c = parseCondition(value);
  if (!c) return <Text label={t("expression")} hint={t("expressionHint")} value={value ?? ""} max={1000} multiline onCommit={(v) => onChange(v || undefined)} />;
  const set = (next: Partial<Condition>) => onChange(formatCondition({ ...c, ...next }));
  const edit = (i: number, x: Clause) => set({ clauses: c.clauses.map((o, n) => (n === i ? x : o)) });
  const start = (): Clause => (received ? { path: `${RECEIVED}${te("receivedField")}`, op: "==", value: "" } : first(sources[0]!));
  const key = (v: Clause["value"]) => JSON.stringify(v);
  if (!received && !sources.length && !c.clauses.length) return <p className="text-xs text-ax-muted">{t("nothing")}</p>;
  return (
    <div className="grid gap-2 text-sm">
      {c.clauses.length > 1 && <select aria-label={t("join")} className={fieldCls} value={c.join} onChange={(e) => set({ join: e.target.value as "&&" })}><option value="&&">{t("all")}</option><option value="||">{t("any")}</option></select>}
      {c.clauses.map((x, i) => {
        const free = received && x.path.startsWith(RECEIVED);
        const src = sources.find((s) => s.path === x.path);
        const known = src?.values.some((v) => v.value === x.value);
        return (
          <div key={i} className="grid grid-cols-[1fr_auto] gap-1.5 rounded-ax-sm border border-ax-border p-2">
            <select aria-label={t("field")} className={fieldCls} value={free ? RECEIVED : x.path} onChange={(e) => { if (e.target.value === RECEIVED) return edit(i, start()); const s = sources.find((o) => o.path === e.target.value)!; edit(i, first(s)); }}>
              {received && <option value={RECEIVED}>{te("received")}</option>}
              {!src && !free && <option value={x.path}>{x.path}</option>}
              {sources.map((s) => <option key={s.path} value={s.path}>{s.label}</option>)}
            </select>
            <button type="button" className={iconBtn} aria-label={t("remove")} title={t("remove")} onClick={() => set({ clauses: c.clauses.filter((_, n) => n !== i) })}><Trash2 aria-hidden className="size-4" /></button>
            {free && <div className="col-span-2"><Text label={t("receivedName")} hint={t("receivedHint")} value={x.path.slice(RECEIVED.length)} max={120}
              onCommit={(v) => { if (/^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$/.test(v)) edit(i, { ...x, path: `${RECEIVED}${v}` }); }} /></div>}
            <div className="col-span-2 flex gap-1.5">
              <select aria-label={t("operator")} className={`${fieldCls} w-auto`} value={x.op} onChange={(e) => edit(i, { ...x, op: e.target.value as Op })}>{OPS.filter((o) => o === "==" || o === "!=" || o === x.op || src?.input === "number" || src?.input === "date").map((o) => <option key={o} value={o}>{t(`ops.${OP_KEY[o]}`)}</option>)}</select>
              {free ? <ValueText label={t("value")} value={String(x.value)} onCommit={(v) => edit(i, { ...x, value: typedValue(v) })} />
                : src?.input ? <ValueText key={src.path} type={src.input} label={t("value")} value={String(x.value)} onCommit={(v) => edit(i, { ...x, value: src.input === "number" ? Number(v) || 0 : v.replace(/"/g, "") })} /> : <select aria-label={t("value")} className={fieldCls} value={key(x.value)} onChange={(e) => edit(i, { ...x, value: JSON.parse(e.target.value) as Clause["value"] })}>
                {!known && <option value={key(x.value)}>{String(x.value)}</option>}
                {src?.values.map((v) => <option key={key(v.value)} value={key(v.value)}>{v.label}</option>)}
              </select>}
            </div>
          </div>
        );
      })}
      <button type="button" className={`${secondaryBtn} justify-self-start px-2.5 py-1.5 text-xs`} disabled={!received && !sources.length} onClick={() => set({ clauses: [...c.clauses, start()] })}><Plus aria-hidden className="size-3.5" />{t("add")}</button>
    </div>
  );
}

/** Valor digitado; grava ao sair do campo. */
function ValueText({ label, value, onCommit, type = "text" }: { label: string; value: string; onCommit: (v: string) => void; type?: "text" | "number" | "date" }) {
  const [v, setV] = useState(value);
  return <input aria-label={label} type={type} step="any" className={fieldCls} value={v} maxLength={160} onChange={(e) => setV(e.target.value)} onBlur={() => { if (v !== value) onCommit(v); }} />;
}
