"use client";

import { AlertTriangle, BookOpen, CheckCheck, Cpu, MessagesSquare, Timer, Users, Wrench, Zap } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";
import { AxionAIAvatar } from "@/components/ai-avatar/AxionAIAvatar";
import { LineChart } from "@/components/charts/LineChart";
import { KpiCard, KpiSkeleton } from "@/components/dashboard/KpiCard";
import { Empty } from "@/components/desk/ui";
import { Card, EmptyState, PanelHeader } from "@/components/ui/primitives";
import { Link } from "@/i18n/navigation";
import { isSkill, type Governance, type Knowledge, type Overview as Data, type Period, type Skills } from "@/lib/ai-center/api";
import { DemoNote, PeriodPicker, Shell, useErrorLabel, useLoad, usePercent } from "./common";
import { NeuralCore } from "./NeuralCore";

export function Overview() {
  const t = useTranslations("aiCenter");
  const [days, setDays] = useState<Period>(30);
  const { data, failed } = useLoad<Data>(`ai/center?days=${days}`);
  return (
    <Shell actions={<PeriodPicker value={days} onChange={setDays} />}>
      {failed ? <Empty>{t("loadError")}</Empty>
        : !data ? <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <KpiSkeleton key={i} />)}</div>
          : <Panels d={data} />}
    </Shell>
  );
}

const CHARTS = ["runs", "quality", "tokens"] as const;
const KINDS = ["assistant_chat", "portal_chat", "ticket_triage", "article_draft", "flow_proposal"] as const;

function Panels({ d }: { d: Data }) {
  const t = useTranslations("aiCenter");
  const format = useFormatter();
  const pct = usePercent();
  const errorLabel = useErrorLabel();
  const { data: skills } = useLoad<Skills>(`ai/center/skills?days=${d.days}`);
  const { data: knowledge } = useLoad<Knowledge>("ai/center/knowledge");
  const { data: governance } = useLoad<Governance>("ai/center/governance");
  const [chart, setChart] = useState<(typeof CHARTS)[number]>("runs");
  const problems = d.totals.failed + d.totals.refused;
  const compact = (n: number) => format.number(n, { notation: "compact", maximumFractionDigits: 1 });
  const date = (day: string) => new Date(`${day}T00:00:00Z`);
  const state = d.status.provider === "off" ? "off" : !d.status.moduleEnabled ? "module" : d.demo ? "demo" : !d.status.available ? "down" : "on";
  const when = (v: string) => format.dateTime(new Date(v), { dateStyle: "short", timeStyle: "short" });
  const top = skills?.items.filter((s) => s.uses > 0).sort((a, b) => b.uses - a.uses).slice(0, 5) ?? [];
  const rated = d.quality.reduce((n, q) => n + q.helped + q.notHelped, 0);
  const series = chart === "runs" ? [{ key: "runs", label: t("chart.runs"), color: "var(--ax-chart-1)", values: d.series.map((s) => s.runs) }]
    : chart === "tokens" ? [
      { key: "in", label: t("engine.tokensIn"), color: "var(--ax-chart-2)", values: d.series.map((s) => s.inputTokens) },
      { key: "out", label: t("engine.tokensOut"), color: "var(--ax-chart-1)", values: d.series.map((s) => s.outputTokens) },
    ] : [
      { key: "no", label: t("chart.notHelped"), color: "var(--ax-chart-2)", values: d.quality.map((q) => q.notHelped) },
      { key: "yes", label: t("chart.helped"), color: "var(--ax-chart-1)", values: d.quality.map((q) => q.helped) },
    ];
  const empty = chart === "quality" ? !rated : d.totals.runs === 0;

  return (
    <>
      {d.demo && <DemoNote />}
      <Card className="mb-4 flex flex-wrap items-center gap-x-6 gap-y-4 p-5">
        <AxionAIAvatar size={96} state="idle" quality="low" className="overflow-hidden rounded-full ring-1 ring-ax-info/30" />
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2 text-lg font-semibold tracking-tight">
            <span aria-hidden className={`size-2.5 rounded-full ${state === "on" ? "bg-ax-success" : state === "demo" ? "bg-ax-warning" : "bg-ax-danger"}`} />
            {t(`engine.state.${state}`)}
          </p>
          <dl className="mt-3 flex flex-wrap gap-x-8 gap-y-2 text-sm">
            <Fact href="/ai/knowledge" icon={BookOpen} label={t("hero.knows")} value={knowledge ? t("hero.articles", { n: knowledge.published }) : "…"} />
            <Fact href="/ai/training/rules" icon={MessagesSquare} label={t("hero.learned")} value={governance ? t("hero.rules", { n: governance.production.rules.active }) : "…"} />
            <Fact href="/ai/skills" icon={Wrench} label={t("hero.does")} value={skills ? t("hero.skills", { n: skills.items.filter((s) => s.active).length }) : "…"} />
          </dl>
        </div>
      </Card>

      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <KpiCard icon={Zap} tone="accent" label={t("kpi.runs")} value={format.number(d.totals.runs)} info={t("kpi.runsInfo")} infoLabel={t("kpi.info")}
          sub={t("kpi.ok", { n: d.totals.succeeded })} href="/ai/activity" trend={d.series.map((s) => s.runs)} trendLabel={t("chart.aria", { n: d.days })} />
        <KpiCard icon={CheckCheck} tone="success" label={t("kpi.success")} value={pct(d.totals.succeeded, d.totals.runs)} info={t("kpi.successInfo")} infoLabel={t("kpi.info")}
          sub={t("kpi.problemsSub", { n: problems })} unavailable={d.totals.runs ? undefined : t("chart.empty")} />
        <KpiCard icon={Timer} label={t("engine.latency")} value={d.totals.avgLatencyMs == null ? "—" : t("seconds", { n: d.totals.avgLatencyMs / 1000 })}
          info={t("kpi.latencyInfo")} infoLabel={t("kpi.info")} unavailable={d.totals.avgLatencyMs == null ? t("chart.empty") : undefined} />
        <KpiCard icon={Users} label={t("kpi.users")} value={format.number(d.totals.people)} info={t("kpi.usersInfo")} infoLabel={t("kpi.info")} />
      </div>

      <Card className="mt-4 p-5">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-4 md:grid-cols-3">
          <Stat label={t("stats.ticketed")} info={t("stats.ticketedInfo")} value={pct(d.portal.ticketed, d.portal.conversations)} sub={t("stats.ofConversations", { n: d.portal.conversations })} />
          <Stat label={t("stats.noTicket")} info={t("stats.noTicketInfo")} value={pct(d.portal.conversations - d.portal.ticketed, d.portal.conversations)} sub={t("stats.ofConversations", { n: d.portal.conversations })} />
          <Stat label={t("stats.decision")} info={t("stats.decisionInfo")} value={pct(d.neededDecision, d.totals.runs)} sub={t("kpi.decided", { approved: d.decisions.approved, total: d.decisions.approved + d.decisions.rejected })} />
          <Stat label={t("kpi.pending")} info={t("kpi.pendingInfo")} value={<Link href="/ai/activity?status=pending" className="hover:underline">{format.number(d.decisions.pending)}</Link>} />
          <Stat label={t("stats.tokens")} info={t("stats.tokensInfo")} value={compact(d.totals.inputTokens + d.totals.outputTokens)} sub={t("stats.tokensSplit", { input: compact(d.totals.inputTokens), output: compact(d.totals.outputTokens) })} />
          <Stat label={t("stats.cost")} info={t("stats.costInfo")} value={d.status.provider === "local" ? t("stats.costLocal") : "—"}
            sub={d.status.provider === "local" ? t("stats.costLocalSub") : t("stats.costUnknown")} />
        </dl>
      </Card>

      <Card className="mt-4 p-5">
        <PanelHeader icon={Zap} accent title={t(`chart.titles.${chart}`)} action={
          <div role="group" aria-label={t("chart.pick")} className="flex rounded-ax-sm border border-ax-border p-0.5">
            {CHARTS.map((c) => (
              <button key={c} type="button" aria-pressed={c === chart} onClick={() => setChart(c)}
                className={`h-7 rounded-[6px] px-2.5 text-xs font-medium ${c === chart ? "bg-ax-surface-3 text-ax-text" : "text-ax-muted hover:text-ax-text"}`}>{t(`chart.tabs.${c}`)}</button>
            ))}
          </div>} />
        <div className="mt-4">
          {empty ? <EmptyState icon={Zap} title={t(chart === "quality" ? "chart.noRating" : "chart.empty")} body={t(chart === "quality" ? "chart.noRatingBody" : "chart.emptyBody")} /> : (
            <LineChart ariaLabel={t(`chart.titles.${chart}`)} dayHeader={t("chart.day")} height={232}
              labels={d.series.map((s) => format.dateTime(date(s.day), { day: "2-digit", month: "2-digit", timeZone: "UTC" }))}
              tooltipLabels={d.series.map((s) => format.dateTime(date(s.day), { dateStyle: "medium", timeZone: "UTC" }))} series={series} />
          )}
        </div>
      </Card>

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <Ranking title={t("rank.modules")} items={d.modules.map((m) => ({ key: m.kind, name: (KINDS as readonly string[]).includes(m.kind) ? t(`kinds.${m.kind as (typeof KINDS)[number]}`) : m.kind, count: m.count }))} />
        <Ranking title={t("rank.skills")} items={top.map((s) => ({ key: s.key, name: isSkill(s.key) ? t(`skill.${s.key}.name`) : s.key, count: s.uses }))} />
        <Ranking title={t("rank.topics")} hint={t("rank.topicsHint")} items={d.topics.map((x) => ({ key: x.name, name: x.name, count: x.count }))} />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-2">
        <Card className="p-5">
          <PanelHeader icon={Cpu} title={t("engine.title")} action={<Link href="/ai/integrations" className="text-xs text-ax-accent hover:underline">{t("engine.connections")}</Link>} />
          <div className="mt-4 flex gap-5">
            <NeuralCore active={state === "on"} className="size-24" />
            <dl className="grid min-w-0 flex-1 gap-2 text-sm">
              <Line label={t("engine.provider")} value={t(`engine.providers.${d.status.provider}`)} />
              <Line label={t("engine.activeModel")} value={d.status.model ?? "—"} />
              <Line label={t("engine.checked")} value={when(d.engine.checkedAt)} />
              <Line label={t("engine.lastOk")} value={d.engine.lastSuccessAt ? when(d.engine.lastSuccessAt) : "—"} />
              <Line label={t("engine.recent")} value={compact(d.engine.tokens24h)} />
              <Line label={t("engine.connectionErrors")} value={format.number(d.engine.connectionErrors24h)} />
              <Line label={t("engine.daily")} value={d.today.limit === null ? t("engine.unlimited", { used: d.today.used }) : t("engine.of", { used: d.today.used, limit: d.today.limit })} />
            </dl>
          </div>
        </Card>

        <Card className="p-5">
          <PanelHeader icon={AlertTriangle} title={t("errors.title")}
            action={<Link href="/ai/activity?status=failed" className="text-xs text-ax-accent hover:underline">{t("errors.see")}</Link>} />
          {!d.errors.length ? <EmptyState compact icon={CheckCheck} title={t("errors.none")} /> : (
            <ul className="mt-3 divide-y divide-ax-border text-sm">
              {d.errors.map((e) => (
                <li key={e.error ?? ""} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5">
                  <span>{errorLabel(e.error)}</span>
                  <span className="text-xs tabular-nums text-ax-muted">{t("errors.count", { n: e.count, when: when(e.lastAt) })}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}

function Fact({ href, icon: Icon, label, value }: { href: string; icon: typeof Zap; label: string; value: string }) {
  return (
    <div>
      <dt className="inline-flex items-center gap-1.5 text-xs text-ax-muted"><Icon aria-hidden className="size-3.5" />{label}</dt>
      <dd className="font-medium"><Link href={href} className="hover:text-ax-accent">{value}</Link></dd>
    </div>
  );
}

function Stat({ label, info, value, sub }: { label: string; info: string; value: ReactNode; sub?: string }) {
  return (
    <div title={info}>
      <dt className="text-xs text-ax-muted">{label}</dt>
      <dd className="mt-1 text-xl font-semibold tabular-nums">{value}</dd>
      {sub && <dd className="text-xs text-ax-muted">{sub}</dd>}
    </div>
  );
}

function Ranking({ title, hint, items }: { title: string; hint?: string; items: { key: string; name: string; count: number }[] }) {
  const t = useTranslations("aiCenter");
  const format = useFormatter();
  const max = Math.max(1, ...items.map((i) => i.count));
  return (
    <Card className="p-5">
      <h2 className="text-[15px] font-semibold tracking-tight">{title}</h2>
      {hint && <p className="mt-0.5 text-xs text-ax-muted">{hint}</p>}
      {!items.length ? <p className="mt-4 text-sm text-ax-muted">{t("rank.empty")}</p> : (
        <ul className="mt-3 grid gap-2.5 text-sm">
          {items.map((i) => (
            <li key={i.key}>
              <div className="flex justify-between gap-3"><span className="truncate">{i.name}</span><span className="tabular-nums text-ax-muted">{format.number(i.count)}</span></div>
              <div aria-hidden className="mt-1 h-1 rounded-full bg-ax-surface-3"><div className="h-full rounded-full bg-ax-info" style={{ width: `${(i.count / max) * 100}%` }} /></div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Line({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className="text-xs text-ax-muted">{label}</dt>
      <dd className="truncate font-medium tabular-nums" title={value}>{value}</dd>
    </div>
  );
}
