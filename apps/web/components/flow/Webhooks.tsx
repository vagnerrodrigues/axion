"use client";

import { ChevronDown, KeyRound, Trash2, Webhook } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, type FormEvent } from "react";
import { useMe } from "@/components/desk/AppShell";
import { btn, card, Empty, ghostBtn, input } from "@/components/desk/ui";
import { Toasts, useToasts } from "@/components/desk/ticket/parts";
import { EmptyState } from "@/components/ui/primitives";
import { api, ApiError } from "@/lib/desk/api";
import { canManageFlows, type HookEvent, type WebhookEndpoint } from "@/lib/flow";
import { EndpointDetails, EventChecks } from "./Deliveries";
import { CopyLine } from "./HookPanel";
import { Pending, Shell, useActionError, useFailure, useResource } from "./common";

/** Outros sistemas: o que a ação "webhook" dos fluxos pode chamar e quem recebe os eventos do Desk. */
export function WebhooksPage() {
  const t = useTranslations("flow.webhooks");
  const me = useMe();
  if (!canManageFlows(me.role)) return <Shell><Empty>{t("forbidden")}</Empty></Shell>;
  return <Shell><Endpoints readOnly={!!me.support} /></Shell>;
}

function Endpoints({ readOnly }: { readOnly: boolean }) {
  const t = useTranslations("flow.webhooks");
  const { data, error, reload } = useResource<WebhookEndpoint[]>("webhook-endpoints");
  const { toasts, push } = useToasts();
  const actionError = useActionError();
  const failure = useFailure();
  const [secret, setSecret] = useState<{ name: string; value: string } | null>(null);
  const [form, setForm] = useState<{ name: string; url: string; events: HookEvent[] }>({ name: "", url: "", events: [] });
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const text = (e: unknown) => {
    const body = e instanceof ApiError ? (e.body as { reason?: string; flows?: { name: string }[] } | null) : null;
    if (body?.reason) return failure(body.reason);
    if (body?.flows) return t("inUse", { flows: body.flows.map((f) => f.name).join(", ") });
    return actionError(e);
  };
  async function act(fn: () => Promise<WebhookEndpoint | void>, ok: string) {
    setBusy(true);
    let done = false;
    try { const r = await fn(); if (r?.secret) setSecret({ name: r.name, value: r.secret }); push("success", ok); done = true; } catch (e) { push("error", text(e)); }
    await reload(); setBusy(false);
    return done;
  }
  async function add(e: FormEvent) {
    e.preventDefault();
    if (await act(() => api.post<WebhookEndpoint>("webhook-endpoints", { name: form.name.trim(), url: form.url.trim(), events: form.events }), t("created"))) setForm({ name: "", url: "", events: [] });
  }
  return (
    <>
      {secret && (
        <section role="status" className="mb-6 rounded-ax border border-ax-accent/50 bg-ax-accent/10 p-4 text-sm">
          <p className="font-medium">{t("secretTitle", { name: secret.name })}</p><p className="mt-1 text-ax-muted">{t("secretLead")}</p>
          <CopyLine value={secret.value} />
          <button type="button" className={`${ghostBtn} mt-3`} onClick={() => setSecret(null)}>{t("secretDone")}</button>
        </section>
      )}
      {!readOnly && (
        <form onSubmit={add} className={`${card} mb-6 flex flex-wrap items-end gap-3 p-5 text-sm`}>
          <label className="grid min-w-48 flex-1 gap-1">{t("name")}<input className={input} value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} maxLength={120} required placeholder={t("namePlaceholder")} /></label>
          <label className="grid min-w-72 flex-[2] gap-1">{t("url")}<input className={input} type="url" value={form.url} onChange={(e) => setForm((f) => ({ ...f, url: e.target.value }))} maxLength={2000} required placeholder="https://" /></label>
          <div className="w-full"><EventChecks value={form.events} onChange={(events) => setForm((f) => ({ ...f, events }))} /></div>
          <button type="submit" className={btn} disabled={busy}>{t("add")}</button>
        </form>
      )}
      {!data ? <Pending error={error} /> : !data.length ? <div className={card}><EmptyState icon={Webhook} title={t("empty")} body={t("emptyBody")} /></div> : (
        <ul className={`${card} divide-y divide-ax-border`}>
          {data.map((w) => (
            <li key={w.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-4 text-sm">
              <div className="min-w-0 flex-1"><p className="font-medium">{w.name}</p><p className="truncate text-ax-muted" title={w.url}>{w.url}</p></div>
              <button type="button" className={`${ghostBtn} inline-flex items-center gap-2`} aria-expanded={openId === w.id} onClick={() => setOpenId((o) => (o === w.id ? null : w.id))}>{t("details", { n: w.events.length })}<ChevronDown aria-hidden className={`size-4 transition-transform ${openId === w.id ? "rotate-180" : ""}`} /></button>
              <label className="inline-flex items-center gap-2"><input type="checkbox" className="accent-ax-accent" checked={w.enabled} disabled={busy || readOnly}
                onChange={(e) => act(() => api.patch<WebhookEndpoint>(`webhook-endpoints/${w.id}`, { enabled: e.target.checked }), t("saved"))} />{t("enabled")}</label>
              {!readOnly && <>
                <button type="button" className={`${ghostBtn} inline-flex items-center gap-2`} disabled={busy} onClick={() => { if (confirm(t("rotateConfirm", { name: w.name }))) void act(() => api.patch<WebhookEndpoint>(`webhook-endpoints/${w.id}`, { rotateSecret: true }), t("rotated")); }}><KeyRound aria-hidden className="size-4" />{t("rotate")}</button>
                <button type="button" className={`${ghostBtn} p-2 text-ax-danger`} disabled={busy} aria-label={t("remove", { name: w.name })} title={t("remove", { name: w.name })} onClick={() => { if (confirm(t("removeConfirm", { name: w.name }))) void act(() => api.del(`webhook-endpoints/${w.id}`), t("removed")); }}><Trash2 aria-hidden className="size-4" /></button>
              </>}
              {openId === w.id && <EndpointDetails endpoint={w} readOnly={readOnly} busy={busy} act={act} />}
            </li>
          ))}
        </ul>
      )}
      <Toasts toasts={toasts} />
    </>
  );
}
