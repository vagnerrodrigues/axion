"use client";

import { RotateCcw, Send } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { ghostBtn } from "@/components/desk/ui";
import { Pill } from "@/components/itsm/common";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/desk/api";
import { HOOK_EVENTS, type Delivery, type HookEvent, type WebhookEndpoint } from "@/lib/flow";
import { Pending, useFailure, useResource } from "./common";

const TONE = { queued: "info", delivered: "ok", failed: "bad" } as const;
const key = (e: string) => e.replace(".", "_") as "ticket_created";

/** Caixas dos eventos que um destino recebe. */
export function EventChecks({ value, disabled, onChange }: { value: HookEvent[]; disabled?: boolean; onChange: (v: HookEvent[]) => void }) {
  const t = useTranslations("flow.webhooks");
  return (
    <fieldset className="text-sm">
      <legend className="mb-1.5 font-medium">{t("events")}</legend>
      <div className="flex flex-wrap gap-x-5 gap-y-1.5">
        {HOOK_EVENTS.map((e) => <label key={e} className="inline-flex items-center gap-2"><input type="checkbox" className="accent-ax-accent" checked={value.includes(e)} disabled={disabled}
          onChange={(x) => onChange(x.target.checked ? [...value, e] : value.filter((o) => o !== e))} />{t(`eventNames.${key(e)}`)}</label>)}
      </div>
      <p className="mt-1.5 text-xs text-ax-muted">{t("eventsHint")}</p>
    </fieldset>
  );
}

/** Eventos e últimos envios de um destino. */
export function EndpointDetails({ endpoint: w, readOnly, busy, act }: { endpoint: WebhookEndpoint; readOnly: boolean; busy: boolean; act: (fn: () => Promise<WebhookEndpoint | void>, ok: string) => Promise<boolean> }) {
  const t = useTranslations("flow.webhooks");
  const failure = useFailure();
  const format = useFormatter();
  const { data, error, reload } = useResource<{ items: Delivery[] }>(`webhook-endpoints/${w.id}/deliveries`, 5_000);
  const run = async (fn: () => Promise<unknown>, ok: string) => { await act(async () => { await fn(); }, ok); await reload(); };
  return (
    <div className="grid w-full gap-5 border-t border-ax-border pt-4">
      <EventChecks value={w.events} disabled={busy || readOnly} onChange={(events) => { void act(() => api.patch<WebhookEndpoint>(`webhook-endpoints/${w.id}`, { events }), t("saved")); }} />
      <div>
        <div className="mb-2 flex items-center justify-between gap-3"><h3 className="font-medium">{t("deliveries")}</h3>
          {!readOnly && <button type="button" className={`${ghostBtn} inline-flex items-center gap-2 text-xs`} disabled={busy || !w.enabled} onClick={() => run(() => api.post(`webhook-endpoints/${w.id}/ping`, {}), t("pingSent"))}><Send aria-hidden className="size-3.5" />{t("ping")}</button>}</div>
        {!data ? <Pending error={error} /> : !data.items.length ? <p className="text-ax-muted">{t("noDeliveries")}</p> : (
          <ul className="divide-y divide-ax-border rounded-ax-sm border border-ax-border">
            {data.items.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                <Pill k={TONE[d.status]}>{t(`status.${d.status}`)}</Pill>
                <span>{d.event === "ping" ? t("eventNames.ping") : t(`eventNames.${key(d.event)}`)}</span>
                {d.ticketId && <Link href={`/tickets/${d.ticketId}`} className="text-ax-accent hover:underline">#{d.ticketNumber}</Link>}
                {d.error && <span className="text-ax-muted">{failure(d.error)}{d.status === "queued" && ` ${t("willRetry")}`}</span>}
                <time dateTime={d.createdAt} className="ml-auto text-xs text-ax-muted">{format.dateTime(new Date(d.createdAt), { dateStyle: "short", timeStyle: "medium" })}</time>
                {d.status === "failed" && !readOnly && <button type="button" className={`${ghostBtn} inline-flex items-center gap-1.5 px-2 py-1 text-xs`} disabled={busy} onClick={() => run(() => api.post(`webhook-endpoints/${w.id}/deliveries/${d.id}/retry`, {}), t("requeued"))}><RotateCcw aria-hidden className="size-3.5" />{t("resend")}</button>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
