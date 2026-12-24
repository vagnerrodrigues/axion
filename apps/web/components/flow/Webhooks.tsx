"use client";

import { Copy, KeyRound, Trash2, Webhook } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, type FormEvent } from "react";
import { useMe } from "@/components/desk/AppShell";
import { btn, card, Empty, ghostBtn, input } from "@/components/desk/ui";
import { Toasts, useToasts } from "@/components/desk/ticket/parts";
import { EmptyState } from "@/components/ui/primitives";
import { api, ApiError } from "@/lib/desk/api";
import { canManageFlows, type WebhookEndpoint } from "@/lib/flow";
import { Pending, Shell, useActionError, useFailure, useResource } from "./common";

/** Destinos que a ação "webhook" dos fluxos pode chamar. */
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
  const [form, setForm] = useState({ name: "", url: "" });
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
    if (await act(() => api.post<WebhookEndpoint>("webhook-endpoints", { name: form.name.trim(), url: form.url.trim() }), t("created"))) setForm({ name: "", url: "" });
  }
  return (
    <>
      <p className="mb-4 max-w-3xl text-sm text-ax-muted">{t("lead")}</p>
      {secret && (
        <section role="status" className="mb-6 rounded-ax border border-ax-accent/50 bg-ax-accent/10 p-4 text-sm">
          <p className="font-medium">{t("secretTitle", { name: secret.name })}</p><p className="mt-1 text-ax-muted">{t("secretLead")}</p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded-ax-sm bg-ax-bg px-3 py-2">{secret.value}</code>
            <button type="button" className={`${ghostBtn} inline-flex items-center gap-2`} onClick={() => navigator.clipboard.writeText(secret.value).then(() => push("success", t("copied")), () => push("error", t("copyError")))}><Copy aria-hidden className="size-4" />{t("copy")}</button>
            <button type="button" className={ghostBtn} onClick={() => setSecret(null)}>{t("secretDone")}</button>
          </div>
        </section>
      )}
      {!readOnly && (
        <form onSubmit={add} className={`${card} mb-6 flex flex-wrap items-end gap-3 p-5 text-sm`}>
          <label className="grid min-w-48 flex-1 gap-1">{t("name")}<input className={input} value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} maxLength={120} required placeholder={t("namePlaceholder")} /></label>
          <label className="grid min-w-72 flex-[2] gap-1">{t("url")}<input className={input} type="url" value={form.url} onChange={(e) => setForm((f) => ({ ...f, url: e.target.value }))} maxLength={2000} required placeholder="https://" /></label>
          <button type="submit" className={btn} disabled={busy}>{t("add")}</button>
        </form>
      )}
      {!data ? <Pending error={error} /> : !data.length ? <div className={card}><EmptyState icon={Webhook} title={t("empty")} body={t("emptyBody")} /></div> : (
        <ul className={`${card} divide-y divide-ax-border`}>
          {data.map((w) => (
            <li key={w.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-4 text-sm">
              <div className="min-w-0 flex-1"><p className="font-medium">{w.name}</p><p className="truncate text-ax-muted" title={w.url}>{w.url}</p></div>
              <label className="inline-flex items-center gap-2"><input type="checkbox" className="accent-ax-accent" checked={w.enabled} disabled={busy || readOnly}
                onChange={(e) => act(() => api.patch<WebhookEndpoint>(`webhook-endpoints/${w.id}`, { enabled: e.target.checked }), t("saved"))} />{t("enabled")}</label>
              {!readOnly && <>
                <button type="button" className={`${ghostBtn} inline-flex items-center gap-2`} disabled={busy} onClick={() => { if (confirm(t("rotateConfirm", { name: w.name }))) void act(() => api.patch<WebhookEndpoint>(`webhook-endpoints/${w.id}`, { rotateSecret: true }), t("rotated")); }}><KeyRound aria-hidden className="size-4" />{t("rotate")}</button>
                <button type="button" className={`${ghostBtn} p-2 text-ax-danger`} disabled={busy} aria-label={t("remove", { name: w.name })} title={t("remove", { name: w.name })} onClick={() => { if (confirm(t("removeConfirm", { name: w.name }))) void act(() => api.del(`webhook-endpoints/${w.id}`), t("removed")); }}><Trash2 aria-hidden className="size-4" /></button>
              </>}
            </li>
          ))}
        </ul>
      )}
      <Toasts toasts={toasts} />
    </>
  );
}
