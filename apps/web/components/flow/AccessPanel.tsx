"use client";

import { Check, Link2, RefreshCw, Share2 } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { card, ghostBtn, input } from "@/components/desk/ui";
import { secondaryBtn } from "@/components/desk/ticket/parts";
import { Link } from "@/i18n/navigation";
import { copyText } from "@/lib/copy";
import { api } from "@/lib/desk/api";
import type { FlowAccess } from "@/lib/flow";
import { IssueText, useActionError, useResource } from "./common";
import { CopyLine } from "./HookPanel";

/** O que o cliente acompanha. Sem o nome das etapas, o resto não tem onde aparecer. */
const SHOW = ["showSteps", "showMap", "showPeople", "showAnswers"] as const;
const HIDE_ALL = { showSteps: false, showMap: false, showPeople: false, showAnswers: false };
const publicUrl = (locale: string, key: string) => `${location.origin}/${locale}/r/${key}`;

/** Com o link ligado, copia o endereço; desligado, leva ao quadro onde ele se liga. */
export function PublicLink({ flowId, linkKey }: { flowId: string; linkKey: string | null }) {
  const t = useTranslations("flow.access");
  const locale = useLocale();
  const [copied, setCopied] = useState(false);
  const cls = `${ghostBtn} inline-flex items-center gap-2`;
  if (!linkKey) return <Link href={`/processes/${flowId}#access`} className={cls}><Link2 aria-hidden className="size-4" />{t("link")}</Link>;
  const copy = async () => { const url = publicUrl(locale, linkKey); if (await copyText(url)) setCopied(true); else prompt(t("address"), url); };
  return <button type="button" className={cls} onClick={copy}>{copied ? <Check aria-hidden className="size-4 text-ax-success" /> : <Link2 aria-hidden className="size-4" />}<span aria-live="polite">{t(copied ? "linkCopied" : "copyLink")}</span></button>;
}

/** Quem é de fora pode iniciar? Pelo portal do cliente, por um link público ou pelos dois. */
export function AccessPanel({ flowId, readOnly, onChange }: { flowId: string; readOnly: boolean; onChange: () => Promise<unknown> }) {
  const { data, reload: read } = useResource<FlowAccess>(`flows/${flowId}/access`);
  const reload = () => Promise.all([read(), onChange()]);
  const box = useRef<HTMLDivElement>(null);
  const ready = !!data;
  // O quadro chega depois da página: quem veio pelo botão "Link público" é levado até ele.
  useEffect(() => {
    if (ready && location.hash === "#access") box.current?.scrollIntoView({ block: "center" });
  }, [ready]);
  return data && <div ref={box} id="access"><Body key={JSON.stringify([data.linkKey, data.message])} flowId={flowId} a={data} readOnly={readOnly} reload={reload} /></div>;
}

function Body({ flowId, a, readOnly, reload }: { flowId: string; a: FlowAccess; readOnly: boolean; reload: () => Promise<unknown> }) {
  const t = useTranslations("flow.access");
  const locale = useLocale();
  const format = useFormatter();
  const errorText = useActionError();
  const [message, setMessage] = useState(a.message ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = a.portal || a.link;
  const blocked = a.issues.length > 0 && !open;
  async function act(fn: () => Promise<unknown>) {
    setBusy(true); setError(null);
    try { await fn(); } catch (e) { setError(errorText(e)); }
    await reload(); setBusy(false);
  }
  const save = (v: Partial<FlowAccess>) => act(() => api.put(`flows/${flowId}/access`, { portal: a.portal, link: a.link, ...Object.fromEntries(SHOW.map((k) => [k, a[k]])), message: message.trim() || null, ...v }));
  const off = readOnly || busy;
  const toggle = (key: "portal" | "link" | (typeof SHOW)[number], disabled = false) => (
    <label className="flex items-start gap-2.5"><input type="checkbox" className="mt-0.5 size-4 flex-none accent-ax-accent" checked={a[key]} disabled={off || disabled} onChange={(e) => save(key === "showSteps" && !e.target.checked ? HIDE_ALL : { [key]: e.target.checked })} />
      <span>{t(key)}<span className="block text-xs text-ax-muted">{t(`${key}Hint`)}</span></span></label>
  );
  return (
    <section className={`${card} mb-6 p-5 text-sm`} aria-busy={busy}>
      <h2 className="flex items-center gap-2 font-semibold"><Share2 aria-hidden className="size-4 text-ax-accent" />{t("title")}</h2>
      <p className="mt-1 max-w-3xl text-ax-muted">{t("lead")}</p>
      {a.issues.length > 0 && <ul className="mt-3 list-disc space-y-1 rounded-ax-sm border border-ax-warning/40 bg-ax-warning/10 py-2 pl-8 pr-3">{a.issues.map((i, n) => <li key={n}><IssueText i={i} /></li>)}</ul>}
      <div className="mt-4 grid gap-4 md:grid-cols-2">{toggle("portal", blocked)}{toggle("link", blocked)}</div>
      <fieldset className="mt-5 border-t border-ax-border pt-4"><legend className="sr-only">{t("show")}</legend>
        <p aria-hidden className="font-medium">{t("show")}</p><p className="mt-1 max-w-3xl text-xs text-ax-muted">{t("never")}</p>
        <div className="mt-3 grid gap-4 md:grid-cols-2">{SHOW.map((k) => <div key={k}>{toggle(k, !open)}</div>)}</div>
        {a.showAnswers && <p className="mt-3 rounded-ax-sm border-l-2 border-ax-info bg-ax-bg px-3 py-2">{a.shared.length ? t("shared", { list: format.list(a.shared) }) : t("sharedNone")}</p>}</fieldset>
      {a.linkKey && <div className="mt-4"><p className="text-xs text-ax-muted">{t("address")}</p><CopyLine value={publicUrl(locale, a.linkKey)} />
        {!readOnly && <button type="button" className="mt-2 inline-flex items-center gap-1.5 text-xs text-ax-muted hover:text-ax-text" disabled={busy} onClick={() => { if (confirm(t("rotateConfirm"))) void act(() => api.post(`flows/${flowId}/access/rotate`, {})); }}><RefreshCw aria-hidden className="size-3.5" />{t("rotate")}</button>}</div>}
      {open && !a.active && <p className="mt-3 text-ax-warning">{t("inactive")}</p>}
      {open && <form className="mt-4 grid max-w-2xl gap-1.5" onSubmit={(e) => { e.preventDefault(); void save({}); }}>
        <label className="grid gap-1.5"><span className="text-xs text-ax-muted">{t("message")}</span><textarea className={`${input} min-h-16`} maxLength={500} value={message} disabled={off} placeholder={t("messagePlaceholder")} onChange={(e) => setMessage(e.target.value)} /></label>
        {message.trim() !== (a.message ?? "") && <button type="submit" className={`${secondaryBtn} justify-self-start`} disabled={off}>{t("saveMessage")}</button>}</form>}
      <p role="alert" className="mt-3 text-ax-danger empty:hidden">{error}</p>
    </section>
  );
}
