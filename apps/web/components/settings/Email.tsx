"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { btn, ghostBtn, input } from "@/components/desk/ui";
import { api, ApiError } from "@/lib/desk/api";
import { Section, Status } from "./Settings";

interface Rules {
  disabledEvents: string[]; csatEnabled: boolean; csatOn: "closed" | "resolved"; csatExpiryDays: number;
  npsEnabled: boolean; npsEveryDays: number; minIntervalDays: number; emailEnabled: boolean; toggles: string[];
}
interface Template { event: string; subject: string; body: string; custom: boolean; variables: string[]; required: string[] }
const LOCALES = ["pt-BR", "en", "es"] as const;
const braces = (v: string) => `{{${v}}}`;

export function EmailSettings() {
  return <><Sending /><Templates /></>;
}

/** O que é enviado e quando. */
function Sending() {
  const t = useTranslations("email");
  const label = t as unknown as (key: string) => string;
  const [rules, setRules] = useState<Rules | null>(null);
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  useEffect(() => {
    let alive = true;
    api.get<Rules>("email/settings").then((r) => alive && setRules(r), () => alive && setMsg({ err: t("error") }));
    return () => { alive = false; };
  }, [t]);
  if (!rules) return <Status err={msg.err} />;

  const set = (patch: Partial<Rules>) => setRules({ ...rules, ...patch });
  async function save(e: FormEvent) {
    e.preventDefault(); setMsg({});
    const { disabledEvents, csatEnabled, csatOn, csatExpiryDays, npsEnabled, npsEveryDays, minIntervalDays } = rules!;
    const body = { disabledEvents, csatEnabled, csatOn, csatExpiryDays, npsEnabled, npsEveryDays, minIntervalDays };
    try { setRules(await api.put<Rules>("email/settings", body)); setMsg({ ok: t("saved") }); }
    catch { setMsg({ err: t("error") }); }
  }
  const check = (checked: boolean, onChange: (v: boolean) => void, text: string) => (
    <label className="flex items-center gap-2"><input type="checkbox" className="accent-ax-accent" checked={checked} onChange={(e) => onChange(e.target.checked)} />{text}</label>
  );
  const number = (key: "csatExpiryDays" | "npsEveryDays" | "minIntervalDays", min: number, max: number) => (
    <label className="grid gap-1">{label(`rules.${key}`)}
      <input className={input} type="number" min={min} max={max} required value={rules[key]} onChange={(e) => set({ [key]: Number(e.target.value) })} />
    </label>
  );

  return (
    <Section title={t("rules.title")} lead={t("rules.lead")}>
      {!rules.emailEnabled && <p role="status" className="mb-4 rounded-ax bg-ax-warning/10 px-3 py-2 text-sm text-ax-warning">{t("disabled")}</p>}
      <form onSubmit={save} className="grid max-w-xl gap-5 text-sm">
        <fieldset className="grid gap-2"><legend className="mb-2 font-medium">{t("rules.events")}</legend>
          {rules.toggles.map((k) => <div key={k}>{check(!rules.disabledEvents.includes(k), (on) => set({ disabledEvents: on ? rules.disabledEvents.filter((x) => x !== k) : [...rules.disabledEvents, k] }), label(`events.${k}`))}</div>)}
        </fieldset>
        <fieldset className="grid gap-3"><legend className="mb-2 font-medium">CSAT</legend>
          {check(rules.csatEnabled, (csatEnabled) => set({ csatEnabled }), t("rules.csatEnabled"))}
          <label className="grid gap-1">{t("rules.csatOn")}
            <select className={input} value={rules.csatOn} onChange={(e) => set({ csatOn: e.target.value as Rules["csatOn"] })}>
              <option value="closed">{t("rules.onClosed")}</option><option value="resolved">{t("rules.onResolved")}</option>
            </select>
          </label>
          {number("csatExpiryDays", 1, 90)}
        </fieldset>
        <fieldset className="grid gap-3"><legend className="mb-2 font-medium">NPS</legend>
          {check(rules.npsEnabled, (npsEnabled) => set({ npsEnabled }), t("rules.npsEnabled"))}
          {number("npsEveryDays", 30, 365)}
          {number("minIntervalDays", 0, 90)}
        </fieldset>
        <div className="flex items-center gap-3"><button type="submit" className={btn}>{t("save")}</button><Status ok={msg.ok} err={msg.err} /></div>
      </form>
    </Section>
  );
}

/** Editor dos textos, por evento e idioma. */
function Templates() {
  const t = useTranslations("email");
  const label = t as unknown as (key: string) => string;
  const [locale, setLocale] = useState<(typeof LOCALES)[number]>("pt-BR");
  const [items, setItems] = useState<Template[]>([]);
  const [event, setEvent] = useState("invitation");
  const [draft, setDraft] = useState<{ subject: string; body: string } | null>(null);
  const [preview, setPreview] = useState<{ subject: string; html: string } | null>(null);
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  const body = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    let alive = true;
    api.get<{ items: Template[] }>(`email/templates?locale=${locale}`).then((r) => alive && setItems(r.items), () => alive && setMsg({ err: t("error") }));
    return () => { alive = false; };
  }, [locale, t]);

  const current = items.find((i) => i.event === event);
  if (!current) return <Status err={msg.err} />;
  const value = draft ?? current;
  const url = `email/templates/${event}/${locale}`;
  const content = { subject: value.subject, body: value.body };
  const reset = () => { setDraft(null); setPreview(null); setMsg({}); };
  const fail = (x: unknown) => {
    const e = x instanceof ApiError ? x : null;
    const names = ((e?.body as { variables?: string[] } | null)?.variables ?? []).map(braces).join(", ");
    setMsg({ err: e?.code === "unknown_variable" ? t("editor.unknown", { names }) : e?.code === "missing_variable" ? t("editor.missing", { names })
      : e?.code === "email_disabled" ? t("disabled") : e?.code === "email_failed" ? t("editor.failed") : t("error") });
  };
  const replace = (next: Partial<Template>) => setItems((list) => list.map((i) => (i.event === event ? { ...i, ...next } : i)));
  const run = async (fn: () => Promise<void>) => { setMsg({}); try { await fn(); } catch (x) { fail(x); } };
  const insert = (v: string) => {
    const el = body.current;
    const at = el?.selectionStart ?? value.body.length;
    setDraft({ ...content, body: value.body.slice(0, at) + braces(v) + value.body.slice(el?.selectionEnd ?? at) });
    el?.focus();
  };

  return (
    <Section title={t("editor.title")} lead={t("editor.lead")}>
      <div className="grid max-w-2xl gap-3 text-sm">
        <div className="flex flex-wrap gap-3">
          <label className="grid min-w-60 flex-1 gap-1">{t("editor.event")}
            <select className={input} value={event} onChange={(e) => { setEvent(e.target.value); reset(); }}>
              {items.map((i) => <option key={i.event} value={i.event}>{label(`events.${i.event}`)}{i.custom ? ` • ${t("editor.custom")}` : ""}</option>)}
            </select>
          </label>
          <label className="grid gap-1">{t("editor.locale")}
            <select className={input} value={locale} onChange={(e) => { setItems([]); setLocale(e.target.value as typeof locale); reset(); }}>
              {LOCALES.map((l) => <option key={l} value={l}>{label(`editor.locales.${l}`)}</option>)}
            </select>
          </label>
        </div>
        <label className="grid gap-1">{t("editor.subject")}<input className={input} maxLength={200} value={value.subject} onChange={(e) => setDraft({ ...content, subject: e.target.value })} /></label>
        <label className="grid gap-1">{t("editor.body")}<textarea ref={body} className={`${input} font-mono`} rows={12} maxLength={5000} value={value.body} onChange={(e) => setDraft({ ...content, body: e.target.value })} /></label>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-ax-muted">{t("editor.variables")}</span>
          {current.variables.map((v) => <button key={v} type="button" className="rounded-ax-sm border border-ax-border px-1.5 py-0.5 font-mono text-xs hover:bg-ax-surface-2" onClick={() => insert(v)}>{braces(v)}</button>)}
        </div>
        <p className="text-xs text-ax-muted">{t("editor.hint")}</p>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={btn} disabled={!draft} onClick={() => run(async () => { replace(await api.put<Template>(url, content)); setDraft(null); setMsg({ ok: t("saved") }); })}>{t("save")}</button>
          <button type="button" className={ghostBtn} onClick={() => run(async () => setPreview(await api.post<{ subject: string; html: string }>(`${url}/preview`, content)))}>{t("editor.preview")}</button>
          <button type="button" className={ghostBtn} onClick={() => run(async () => { const r = await api.post<{ to: string }>(`${url}/test`, content); setMsg({ ok: t("editor.tested", { to: r.to }) }); })}>{t("editor.test")}</button>
          {current.custom && <button type="button" className={ghostBtn} onClick={() => run(async () => { await api.del(url); const r = await api.get<{ items: Template[] }>(`email/templates?locale=${locale}`); setItems(r.items); setDraft(null); setPreview(null); setMsg({ ok: t("editor.restored") }); })}>{t("editor.restore")}</button>}
        </div>
        <Status ok={msg.ok} err={msg.err} />
        {preview && (
          <figure className="overflow-hidden rounded-ax border border-ax-border">
            <figcaption className="border-b border-ax-border px-3 py-2 font-medium">{preview.subject}</figcaption>
            {/* Isolado: o HTML da prévia não roda script nem enxerga a página. */}
            <iframe title={t("editor.preview")} sandbox="" srcDoc={preview.html} className="h-80 w-full bg-white" />
          </figure>
        )}
      </div>
    </Section>
  );
}
