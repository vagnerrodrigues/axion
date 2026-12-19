"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { api, ApiError, type TicketAi } from "@/lib/desk/api";
import { btn, card, ghostBtn, PriorityBadge } from "./ui";

/**
 * Triagem por IA com aprovação humana: a IA só propõe. Aplicar muda o chamado;
 * o rascunho vai para a caixa de resposta para a pessoa revisar e enviar.
 */
export function AiPanel({ ticketId, onApplied, onUseDraft }: {
  ticketId: string; onApplied: () => Promise<void>; onUseDraft: (text: string) => void;
}) {
  const t = useTranslations("desk.ai");
  const tt = useTranslations("desk.ticket.types");
  const format = useFormatter();
  const [data, setData] = useState<TicketAi | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => api.get<TicketAi>(`tickets/${ticketId}/ai`).then(setData, () => {}), [ticketId]);
  useEffect(() => {
    let alive = true;
    api.get<TicketAi>(`tickets/${ticketId}/ai`).then((d) => alive && setData(d), () => {});
    return () => { alive = false; };
  }, [ticketId]);

  async function run() {
    setBusy(true); setError(null);
    try {
      const r = await api.post<{ run: { status: string } }>(`tickets/${ticketId}/ai/triage`, {});
      if (r.run.status !== "succeeded") setError(t(r.run.status === "refused" ? "refused" : "failed"));
      await refresh();
    } catch (e) {
      setError(e instanceof ApiError && e.code === "ai_quota" ? t("quota") : e instanceof ApiError && e.code === "ai_disabled" ? t("disabled") : t("failed"));
    }
    setBusy(false);
  }

  async function decide(id: string, approve: boolean) {
    setBusy(true); setError(null);
    try {
      await api.post(`ai/approvals/${id}/${approve ? "approve" : "reject"}`, {});
      await Promise.all([refresh(), approve ? onApplied() : Promise.resolve()]);
    } catch { setError(t("decideError")); }
    setBusy(false);
  }

  if (!data || data.moduleEnabled === false) return null; // módulo desligado pelo operador
  const last = data.runs[0];
  const out = last?.status === "succeeded" ? last.output : null;
  const approval = last ? data.approvals.find((a) => a.runId === last.id) : undefined;

  return (
    <section className={`${card} space-y-3 p-4 text-sm`} aria-label={t("title")}>
      <header className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">{t("title")}</h2>
        {data.enabled && (
          <button className={out ? ghostBtn : btn} type="button" disabled={busy} onClick={run}>
            {busy ? t("running") : out ? t("rerun") : t("run")}
          </button>
        )}
      </header>
      {!data.enabled && <p className="text-xs text-ax-muted">{t("disabled")}</p>}
      {error && <p role="alert" className="text-xs text-ax-danger">{error}</p>}
      {data.enabled && !out && !error && <p className="text-xs text-ax-muted">{t("hint")}</p>}

      {out && (
        <div className="space-y-3">
          <p>{out.summary}</p>
          <dl className="grid grid-cols-2 gap-2 text-xs">
            <div><dt className="text-ax-muted">{t("priority")}</dt><dd className="mt-1"><PriorityBadge p={out.priority} /></dd></div>
            <div><dt className="text-ax-muted">{t("type")}</dt><dd className="mt-1">{tt(out.type as "incident")}</dd></div>
            {out.category && <div><dt className="text-ax-muted">{t("category")}</dt><dd className="mt-1">{out.category}</dd></div>}
            <div><dt className="text-ax-muted">{t("confidence")}</dt><dd className="mt-1">{format.number(out.confidence, { style: "percent" })}</dd></div>
          </dl>
          <p className="text-xs text-ax-muted">{out.rationale}</p>

          {approval?.status === "pending" ? (
            <div className="flex flex-wrap gap-2">
              <button className={btn} type="button" disabled={busy} onClick={() => decide(approval.id, true)}>{t("approve")}</button>
              <button className={ghostBtn} type="button" disabled={busy} onClick={() => decide(approval.id, false)}>{t("reject")}</button>
            </div>
          ) : approval && <p className="text-xs text-ax-muted">{t(`decided.${approval.status as "approved"}`)}</p>}

          <div className="space-y-2 border-t border-ax-border pt-3">
            <p className="text-xs text-ax-muted">{t("draft")}</p>
            <p className="whitespace-pre-wrap rounded-ax-sm bg-ax-bg p-2 text-xs">{out.suggestedReply}</p>
            <button className={ghostBtn} type="button" onClick={() => onUseDraft(out.suggestedReply)}>{t("useDraft")}</button>
          </div>
          <p className="text-[11px] text-ax-muted">{t("footer", { model: last!.model })}</p>
        </div>
      )}
    </section>
  );
}
