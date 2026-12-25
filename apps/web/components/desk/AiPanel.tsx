"use client";

import { Check, CornerDownLeft, Lightbulb, RefreshCw, Sparkles, X } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { Card, InfoTip, PanelHeader, Skeleton } from "@/components/ui/primitives";
import { api, ApiError, type Priority, type TicketAi } from "@/lib/desk/api";
import { PRIORITY_DOT, primaryBtn, secondaryBtn, Spinner } from "./ticket/parts";

/**
 * Triagem por IA com aprovação humana: a IA só propõe. Tudo aqui é sugestão (marcado como tal) até
 * alguém aplicar; aplicar muda o chamado e o rascunho só vai para a caixa de resposta para revisão.
 */
export function AiPanel({ ticketId, current, onApplied, onUseDraft, readOnly }: {
  ticketId: string; current?: { priority: Priority; type: string };
  onApplied: () => Promise<void>; onUseDraft: (text: string) => void; readOnly?: boolean;
}) {
  const t = useTranslations("desk.ai");
  const tt = useTranslations("desk.ticket.types");
  const tp = useTranslations("desk.priority");
  const format = useFormatter();
  const [data, setData] = useState<TicketAi | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState<false | "run" | "approve" | "reject">(false);
  const [error, setError] = useState<string | null>(null);
  const [showDraft, setShowDraft] = useState(false);

  const refresh = useCallback(() => api.get<TicketAi>(`tickets/${ticketId}/ai`).then(setData, () => {}), [ticketId]);
  useEffect(() => {
    let alive = true;
    api.get<TicketAi>(`tickets/${ticketId}/ai`).then((d) => alive && setData(d), () => {}).finally(() => alive && setLoaded(true));
    return () => { alive = false; };
  }, [ticketId]);

  // Triagem automática em andamento: acompanha até terminar e atualiza o chamado (a categoria pode ter mudado).
  const triaging = !!data?.enabled && !data.runs.length && (data.job?.status === "queued" || data.job?.status === "running");
  useEffect(() => {
    if (!triaging) return;
    let alive = true;
    const timer = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      api.get<TicketAi>(`tickets/${ticketId}/ai`).then((d) => {
        if (!alive) return;
        setData(d);
        if (d.runs.length || (d.job?.status !== "queued" && d.job?.status !== "running")) void onApplied();
      }, () => {});
    }, 3_000);
    return () => { alive = false; clearInterval(timer); };
  }, [triaging, ticketId, onApplied]);

  async function run() {
    setBusy("run"); setError(null);
    try {
      const r = await api.post<{ run: { status: string } }>(`tickets/${ticketId}/ai/triage`, {});
      if (r.run.status !== "succeeded") setError(t(r.run.status === "refused" ? "refused" : "failed"));
      await refresh();
    } catch (e) {
      setError(e instanceof ApiError && e.code === "ai_quota" ? t("quota") : e instanceof ApiError && e.code === "ai_disabled" ? t("disabled") : e instanceof ApiError && e.code === "ai_unavailable" ? t("unavailable") : t("failed"));
    }
    setBusy(false);
  }

  async function decide(id: string, approve: boolean) {
    setBusy(approve ? "approve" : "reject"); setError(null);
    try {
      await api.post(`ai/approvals/${id}/${approve ? "approve" : "reject"}`, {});
      await Promise.all([refresh(), approve ? onApplied() : Promise.resolve()]);
    } catch { setError(t("decideError")); }
    setBusy(false);
  }

  if (!loaded) return <Card className="space-y-3 p-5"><Skeleton className="h-5 w-32" /><Skeleton className="h-20 w-full" /></Card>;
  if (!data || data.moduleEnabled === false) return null; // módulo desligado pelo operador
  const last = data.runs[0];
  const out = last?.status === "succeeded" ? last.output : null;
  const approval = last ? data.approvals.find((a) => a.runId === last.id) : undefined;
  const pending = approval?.status === "pending";

  return (
    <Card className="p-5" aria-label={t("title")}>
      <PanelHeader icon={Sparkles} accent title={t("title")}
        action={data.enabled && !readOnly && (
          <button className={out ? `${secondaryBtn} px-2.5 py-1.5 text-xs` : `${primaryBtn} px-3 py-1.5 text-xs`} type="button" disabled={!!busy} onClick={run}>
            {busy === "run" ? <Spinner className="size-3.5" /> : <RefreshCw aria-hidden className="size-3.5" />}
            {busy === "run" ? t("running") : out ? t("rerun") : t("run")}
          </button>
        )} />
      {!data.enabled && <p className="mt-3 text-xs text-ax-muted">{t("disabled")}</p>}
      {error && <p role="alert" className="mt-3 text-xs text-ax-danger">{error}</p>}
      {triaging && !error && <p role="status" className="mt-3 flex items-center gap-2 text-xs text-ax-muted"><Spinner className="size-3.5" />{t("triaging")}</p>}
      {data.enabled && !out && !triaging && !error && <p className="mt-3 text-xs leading-relaxed text-ax-muted">{t("hint")}</p>}

      {out && (
        <div className="mt-4 space-y-3 text-sm">
          <div className="rounded-ax-lg border border-dashed border-ax-accent/45 bg-ax-accent/[0.06] p-3.5">
            <p className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-ax-accent">
              <Lightbulb aria-hidden className="size-3.5" />{t("suggestion")}
              <span className="ml-auto"><InfoTip label={t("whatIsSuggestion")}>{t("suggestionTip")}</InfoTip></span>
            </p>
            <p className="leading-relaxed">{out.summary}</p>
            <div className="mt-3 flex items-center gap-2 text-xs text-ax-muted">
              <span>{t("confidence")}</span>
              <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-ax-surface-3" role="meter" aria-label={t("confidence")}
                aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(out.confidence * 100)}>
                <span className="block h-full rounded-full bg-ax-accent" style={{ width: `${Math.round(out.confidence * 100)}%` }} />
              </span>
              <span className="font-semibold tabular-nums text-ax-text">{format.number(out.confidence, { style: "percent" })}</span>
            </div>
          </div>

          <dl className="space-y-2 text-xs">
            <Row label={t("type")} value={tt(out.type as "incident")} now={current && current.type !== out.type ? tt(current.type as "incident") : null} />
            {out.category && (data.autoCategory
              ? <div className="grid grid-cols-[96px_minmax(0,1fr)] items-start gap-2">
                  <dt className="text-ax-muted">{t("category")}</dt>
                  <dd><span className="font-medium">{out.category}</span>
                    <span className="mt-0.5 flex items-center gap-1 text-ax-success"><Check aria-hidden className="size-3" />{t("autoApplied", { value: format.number(out.categoryConfidence ?? 0, { style: "percent" }) })}</span></dd>
                </div>
              : <Row label={t("category")} value={out.category} />)}
            <Row label={t("priority")}
              value={<span className="inline-flex items-center gap-1.5"><span className={`size-2 rounded-full ${PRIORITY_DOT[out.priority]}`} />{tp(out.priority)}</span>}
              now={current && current.priority !== out.priority ? tp(current.priority) : null} />
          </dl>
          <p className="text-xs leading-relaxed text-ax-muted">{out.rationale}</p>

          {pending && !readOnly ? (
            <div className="grid grid-cols-2 gap-2">
              <button className={primaryBtn} type="button" disabled={!!busy} onClick={() => decide(approval!.id, true)}>
                {busy === "approve" ? <Spinner /> : <Check aria-hidden className="size-4" />}{t("approve")}
              </button>
              <button className={secondaryBtn} type="button" disabled={!!busy} onClick={() => decide(approval!.id, false)}>
                {busy === "reject" ? <Spinner /> : <X aria-hidden className="size-4" />}{t("reject")}
              </button>
            </div>
          ) : approval && (
            <p className={`flex items-center gap-1.5 text-xs ${approval.status === "approved" ? "text-ax-success" : "text-ax-muted"}`}>
              {approval.status === "approved" && <Check aria-hidden className="size-3.5" />}{t(`decided.${approval.status as "approved"}`)}
            </p>
          )}

          <div className="border-t border-ax-border pt-3">
            <button type="button" onClick={() => setShowDraft((s) => !s)} aria-expanded={showDraft}
              className="flex w-full items-center justify-between text-xs font-medium text-ax-muted hover:text-ax-text">
              {t("draft")}<span className="text-ax-subtle">{showDraft ? "−" : "+"}</span>
            </button>
            {showDraft && <p className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded-ax-sm bg-ax-bg p-2.5 text-xs leading-relaxed">{out.suggestedReply}</p>}
            {!readOnly && (
              <button className={`${secondaryBtn} mt-2 w-full text-xs`} type="button" onClick={() => onUseDraft(out.suggestedReply)}>
                <CornerDownLeft aria-hidden className="size-3.5" />{t("useDraft")}
              </button>
            )}
          </div>
          <p className="text-[11px] text-ax-subtle">{t("footer", { model: last!.model })}</p>
        </div>
      )}
    </Card>
  );
}

function Row({ label, value, now }: { label: string; value: React.ReactNode; now?: string | null }) {
  const t = useTranslations("desk.ai");
  return (
    <div className="grid grid-cols-[96px_minmax(0,1fr)] items-start gap-2">
      <dt className="pt-0.5 text-ax-muted">{label}</dt>
      <dd>
        <span className="inline-flex items-center gap-1.5 rounded-ax-sm border border-dashed border-ax-accent/40 px-1.5 py-0.5 font-medium">{value}</span>
        {now && <span className="ml-2 text-ax-subtle">{t("current", { value: now })}</span>}
      </dd>
    </div>
  );
}
