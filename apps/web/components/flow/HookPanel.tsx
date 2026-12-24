"use client";

import { Copy, Webhook } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { btn, card, ghostBtn } from "@/components/desk/ui";
import { API_URL } from "@/lib/auth/adapter";
import { api } from "@/lib/desk/api";
import type { FlowHook } from "@/lib/flow";
import { useResource } from "./common";

type Act = (fn: () => Promise<unknown>, ok: string) => Promise<boolean>;

/** Endereço que outro sistema chama para iniciar o fluxo. Aparece inteiro só ao criar: no banco fica o hash. */
export function HookPanel({ flowId, active, readOnly, busy, act }: { flowId: string; active: boolean; readOnly: boolean; busy: boolean; act: Act }) {
  const t = useTranslations("flow.hook");
  const format = useFormatter();
  const { data, reload } = useResource<{ hook: FlowHook | null }>(`flows/${flowId}/hook`);
  const [url, setUrl] = useState<string | null>(null);
  if (!data) return null;
  const when = (s: string) => format.dateTime(new Date(s), { dateStyle: "short", timeStyle: "short" });
  async function rotate() {
    if (data!.hook && !confirm(t("rotateConfirm"))) return;
    await act(async () => { const r = await api.post<{ path: string }>(`flows/${flowId}/hook`, {}); setUrl(new URL(r.path, API_URL || location.origin).toString()); }, t("created"));
    await reload();
  }
  async function remove() {
    if (!confirm(t("removeConfirm"))) return;
    await act(async () => { await api.del(`flows/${flowId}/hook`); setUrl(null); }, t("removed"));
    await reload();
  }
  const curl = url && `curl -X POST '${url}' \\\n  -H 'Content-Type: application/json' \\\n  -d '{"title": "Disk full", "message": "srv-01 at 97%"}'`;
  return (
    <section className={`${card} mb-6 p-5 text-sm`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl"><h2 className="flex items-center gap-2 font-semibold"><Webhook aria-hidden className="size-4 text-ax-accent" />{t("title")}</h2>
          <p className="mt-1 text-ax-muted">{data.hook ? `${t("ends", { hint: data.hook.hint })} ${data.hook.lastUsedAt ? t("lastUsed", { when: when(data.hook.lastUsedAt) }) : t("neverUsed")}` : t("lead")}</p>
          {data.hook && !active && <p className="mt-1 text-ax-warning">{t("inactive")}</p>}</div>
        {!readOnly && <div className="flex gap-2">
          <button type="button" className={data.hook ? ghostBtn : btn} disabled={busy} onClick={rotate}>{t(data.hook ? "rotate" : "create")}</button>
          {data.hook && <button type="button" className={`${ghostBtn} text-ax-danger`} disabled={busy} onClick={remove}>{t("remove")}</button>}
        </div>}
      </div>
      {url && (
        <div role="status" className="mt-4 rounded-ax border border-ax-accent/50 bg-ax-accent/10 p-4">
          <p className="font-medium">{t("copyNow")}</p>
          <CopyLine value={url} />
          <p className="mt-3 text-ax-muted">{t("example")}</p>
          <pre className="mt-1 overflow-x-auto rounded-ax-sm bg-ax-bg px-3 py-2 text-xs">{curl}</pre>
        </div>
      )}
    </section>
  );
}

/** Valor que só aparece uma vez, com botão de copiar. */
export function CopyLine({ value }: { value: string }) {
  const t = useTranslations("flow.hook");
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <code className="min-w-0 flex-1 break-all rounded-ax-sm bg-ax-bg px-3 py-2">{value}</code>
      <button type="button" className={`${ghostBtn} inline-flex items-center gap-2`} onClick={() => navigator.clipboard?.writeText(value).then(() => setState("copied"), () => setState("failed")) ?? setState("failed")}><Copy aria-hidden className="size-4" />{t(state === "copied" ? "copied" : "copy")}</button>
      {state === "failed" && <p role="alert" className="w-full text-xs text-ax-warning">{t("copyError")}</p>}
    </div>
  );
}
