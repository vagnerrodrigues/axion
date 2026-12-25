"use client";

import { AlertTriangle, CheckCheck, Coins, Cpu, Gauge, Inbox, Timer, Zap } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { LineChart } from "@/components/charts/LineChart";
import { KpiCard, KpiSkeleton } from "@/components/dashboard/KpiCard";
import { Empty } from "@/components/desk/ui";
import { Card, EmptyState, PanelHeader } from "@/components/ui/primitives";
import { Link } from "@/i18n/navigation";
import type { Overview as Data, Period } from "@/lib/ai-center/api";
import { DemoNote, PeriodPicker, Shell, useErrorLabel, useLoad, usePercent } from "./common";

export function Overview() {
  const t = useTranslations("aiCenter");
  const [days, setDays] = useState<Period>(30);
  const { data, failed } = useLoad<Data>(`ai/center?days=${days}`);
  return (
    <Shell actions={<PeriodPicker value={days} onChange={setDays} />}>
      {failed ? <Empty>{t("loadError")}</Empty>
        : !data ? <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <KpiSkeleton key={i} />)}</div>
          : <Panels d={data} />}
    </Shell>
  );
}

function Panels({ d }: { d: Data }) {
  const t = useTranslations("aiCenter");
  const format = useFormatter();
  const pct = usePercent();
  const errorLabel = useErrorLabel();
  const decided = d.decisions.approved + d.decisions.rejected;
  const problems = d.totals.failed + d.totals.refused;
  const compact = (n: number) => format.number(n, { notation: "compact", maximumFractionDigits: 1 });
  const date = (day: string) => new Date(`${day}T00:00:00Z`);
  const state = d.status.provider === "off" ? "off" : !d.status.moduleEnabled ? "module" : d.demo ? "demo" : !d.status.available ? "down" : "on";
  const limit = d.today.limit;
  const used = limit === null ? 0 : Math.min(1, limit ? d.today.used / limit : 1);

  return (
    <>
      {d.demo && <DemoNote />}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <KpiCard icon={Zap} tone="accent" label={t("kpi.runs")} value={format.number(d.totals.runs)} info={t("kpi.runsInfo")} infoLabel={t("kpi.info")}
          sub={t("kpi.people", { n: d.totals.people })} href="/ai/activity" trend={d.series.map((s) => s.runs)} trendLabel={t("chart.aria", { n: d.days })} />
        <KpiCard icon={CheckCheck} tone="success" label={t("kpi.approval")} value={pct(d.decisions.approved, decided)} info={t("kpi.approvalInfo")} infoLabel={t("kpi.info")}
          sub={t("kpi.decided", { approved: d.decisions.approved, total: decided })} unavailable={decided ? undefined : t("kpi.noDecisions")} />
        <KpiCard icon={Inbox} tone={d.decisions.pending ? "warning" : "neutral"} label={t("kpi.pending")} value={format.number(d.decisions.pending)}
          info={t("kpi.pendingInfo")} infoLabel={t("kpi.info")} href="/ai/activity?status=pending" />
        <KpiCard icon={AlertTriangle} tone={problems ? "danger" : "neutral"} label={t("kpi.problems")} value={format.number(problems)}
          sub={d.totals.runs ? t("kpi.ofRuns", { pct: pct(problems, d.totals.runs) }) : undefined} info={t("kpi.problemsInfo")} infoLabel={t("kpi.info")} />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-[1fr_22rem]">
        <Card className="p-5">
          <PanelHeader icon={Zap} accent title={t("chart.title")} />
          <div className="mt-4">
            {d.totals.runs === 0 ? <EmptyState icon={Zap} title={t("chart.empty")} body={t("chart.emptyBody")} /> : (
              <LineChart ariaLabel={t("chart.aria", { n: d.days })} dayHeader={t("chart.day")} height={232}
                labels={d.series.map((s) => format.dateTime(date(s.day), { day: "2-digit", month: "2-digit", timeZone: "UTC" }))}
                tooltipLabels={d.series.map((s) => format.dateTime(date(s.day), { dateStyle: "medium", timeZone: "UTC" }))}
                series={[{ key: "runs", label: t("chart.runs"), color: "var(--ax-chart-1)", values: d.series.map((s) => s.runs) }]} />
            )}
          </div>
        </Card>

        <Card className="flex flex-col gap-4 p-5">
          <PanelHeader icon={Cpu} title={t("engine.title")} />
          <div>
            <p className="flex items-center gap-2 text-sm font-medium">
              <span aria-hidden className={`size-2 rounded-full ${state === "on" ? "bg-ax-success" : state === "demo" ? "bg-ax-warning" : "bg-ax-danger"}`} />
              {t(`engine.state.${state}`)}
            </p>
            {d.status.model && <p className="mt-1 text-xs text-ax-muted">{t("engine.model", { model: d.status.model })}</p>}
          </div>
          <div>
            <div className="flex justify-between gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 text-ax-muted"><Gauge aria-hidden className="size-3.5" />{t("engine.daily")}</span>
              <span className="font-medium tabular-nums">{limit === null ? t("engine.unlimited", { used: d.today.used }) : t("engine.of", { used: d.today.used, limit })}</span>
            </div>
            {limit !== null && (
              <div role="meter" aria-label={t("engine.daily")} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={Math.min(d.today.used, limit)}
                className="mt-2 h-1.5 overflow-hidden rounded-full bg-ax-surface-3">
                <div className={`h-full rounded-full ${used >= 0.9 ? "bg-ax-danger" : "bg-ax-accent"}`} style={{ width: `${used * 100}%` }} />
              </div>
            )}
          </div>
          <dl className="grid gap-2.5 text-sm">
            <Line icon={Coins} label={t("engine.tokensIn")} value={compact(d.totals.inputTokens)} />
            <Line icon={Coins} label={t("engine.tokensOut")} value={compact(d.totals.outputTokens)} />
            <Line icon={Timer} label={t("engine.latency")} value={d.totals.avgLatencyMs == null ? "—" : t("seconds", { n: d.totals.avgLatencyMs / 1000 })} />
          </dl>
          {d.models.length > 1 && (
            <div className="border-t border-ax-border pt-3">
              <p className="mb-2 text-xs text-ax-muted">{t("engine.byModel")}</p>
              <ul className="grid gap-1.5 text-xs">{d.models.map((m) => (
                <li key={m.model} className="flex justify-between gap-3"><span className="truncate" title={m.model}>{m.model}</span><span className="tabular-nums text-ax-muted">{format.number(m.count)}</span></li>
              ))}</ul>
            </div>
          )}
        </Card>
      </div>

      {d.errors.length > 0 && (
        <Card className="mt-4 p-5">
          <PanelHeader icon={AlertTriangle} title={t("errors.title")}
            action={<Link href="/ai/activity?status=failed" className="text-xs text-ax-accent hover:underline">{t("errors.see")}</Link>} />
          <ul className="mt-3 divide-y divide-ax-border text-sm">
            {d.errors.map((e) => (
              <li key={e.error ?? ""} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5">
                <span>{errorLabel(e.error)}</span>
                <span className="text-xs tabular-nums text-ax-muted">{t("errors.count", { n: e.count, when: format.dateTime(new Date(e.lastAt), { dateStyle: "short", timeStyle: "short" }) })}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}

function Line({ icon: Icon, label, value }: { icon: typeof Coins; label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className="inline-flex items-center gap-1.5 text-xs text-ax-muted"><Icon aria-hidden className="size-3.5" />{label}</dt>
      <dd className="font-medium tabular-nums">{value}</dd>
    </div>
  );
}
