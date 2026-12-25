"use client";

import { ArrowLeft, CheckCheck, Clock3, FolderOpen, Hourglass, TriangleAlert } from "lucide-react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { card, Empty } from "@/components/desk/ui";
import { Segmented } from "@/components/desk/ticket/parts";
import { KpiCard } from "@/components/dashboard/KpiCard";
import { Link } from "@/i18n/navigation";
import type { ProcessInsights, ProcessStat, StepStat } from "@/lib/flow";
import { FlowDiagram, type Marks, type Notes } from "./FlowDiagram";
import { FlowStatusPill, Pending, useDuration, useResource } from "./common";

const PERIODS = ["7", "30", "90"] as const;
export type Period = (typeof PERIODS)[number];
export const periodOf = (raw: string | null): Period => (PERIODS as readonly string[]).includes(raw ?? "") ? (raw as Period) : "30";

/** Todos os processos, ou um por dentro. Tempo corrido, sem descontar noite nem fim de semana. */
export function InsightsPanel({ flowId, days, onDays }: { flowId: string; days: Period; onDays: (d: Period) => void }) {
  const t = useTranslations("flow.insights");
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        {flowId ? <Link href={`/flows/runs?view=panel&days=${days}`} className="inline-flex items-center gap-1.5 text-sm text-ax-muted hover:text-ax-text"><ArrowLeft aria-hidden className="size-4" />{t("all")}</Link> : <p className="text-sm text-ax-muted">{t("lead")}</p>}
        <Segmented size="sm" label={t("period")} value={days} onChange={onDays} options={PERIODS.map((d) => ({ value: d, label: t("days", { n: Number(d) }) }))} />
      </div>
      {flowId ? <OneProcess key={flowId} id={flowId} days={days} /> : <AllProcesses days={days} />}
    </>
  );
}

function AllProcesses({ days }: { days: Period }) {
  const t = useTranslations("flow.insights");
  const format = useFormatter();
  const duration = useDuration();
  const { data, error } = useResource<{ items: ProcessStat[] }>(`flows/insights?days=${days}`, 60_000);
  if (!data) return <Pending error={error} />;
  if (!data.items.length) return <Empty>{t("none")}</Empty>;
  return (
    <ul className="grid gap-3">{data.items.map((p) => (
      <li key={p.id}><Link href={`/flows/runs?view=panel&flowId=${p.id}&days=${days}`} className={`${card} grid gap-4 p-5 transition-colors hover:border-ax-border-strong hover:bg-ax-surface-2 md:grid-cols-[minmax(0,1fr)_auto] md:items-center`}>
        <div className="min-w-0"><p className="flex flex-wrap items-center gap-2.5 font-medium">{p.name}{p.status !== "active" && <FlowStatusPill s={p.status} />}</p>
          <p className="mt-1 text-sm text-ax-muted">{p.slowest && p.slowest.share > 0 ? t("holds", { step: p.slowest.name ?? "—", pct: format.number(p.slowest.share, { style: "percent" }) }) : t("noData")}</p></div>
        <dl className="grid grid-cols-4 gap-5 text-sm">
          <Fig label={t("open")} v={format.number(p.open)} /><Fig label={t("late")} v={format.number(p.late)} bad={p.late > 0} />
          <Fig label={t("completed")} v={format.number(p.completed)} /><Fig label={t("avg")} v={p.avg == null ? "—" : duration(p.avg)} />
        </dl>
      </Link></li>))}</ul>
  );
}
function Fig({ label, v, bad }: { label: string; v: string; bad?: boolean }) {
  return <div className="flex min-w-14 flex-col-reverse justify-end"><dt className="text-xs text-ax-muted">{label}</dt><dd className={`whitespace-nowrap text-lg font-semibold tabular-nums ${bad ? "text-ax-danger" : ""}`}>{v}</dd></div>;
}

function OneProcess({ id, days }: { id: string; days: Period }) {
  const t = useTranslations("flow.insights");
  const tr = useTranslations("app.roles");
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const duration = useDuration();
  const { data: p, error } = useResource<ProcessInsights>(`flows/${id}/insights?days=${days}`, 60_000);
  if (!p) return <Pending error={error} />;
  // Ação automática que resolve na hora só faria volume.
  const steps = p.steps.filter((s) => s.kind !== "action" || s.open > 0 || s.share >= 0.01);
  const tasks = steps.filter((s) => s.kind === "task");
  const done = tasks.reduce((n, s) => n + s.done, 0), doneLate = tasks.reduce((n, s) => n + s.doneLate, 0);
  const hot = p.slowest && p.slowest.share >= 0.3 ? p.slowest.nodeId : null;
  const notes: Notes = Object.fromEntries(steps.map((s) => [s.nodeId, { count: s.open, late: s.late > 0, text: s.avg == null ? undefined : duration(s.avg) }]));
  const marks: Marks = hot ? { [hot]: "hot" } : {};
  const change = p.avg != null && p.prevAvg ? p.avg / p.prevAvg - 1 : null;
  return (
    <>
      <h2 className="mb-4 flex flex-wrap items-center gap-3 text-lg font-semibold"><Link className="hover:text-ax-accent" href={`/processes/${id}`}>{p.name}</Link><FlowStatusPill s={p.status} /></h2>
      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <KpiCard icon={FolderOpen} label={t("open")} value={format.number(p.open)} sub={t("startedIn", { n: p.started })} info={t("openInfo")} infoLabel={t("info")} href={`/flows/runs?kind=process&flowId=${id}&status=running`} />
        <KpiCard icon={TriangleAlert} tone={p.late ? "danger" : "neutral"} label={t("late")} value={format.number(p.late)} info={t("lateInfo")} infoLabel={t("info")} href={`/flows/runs?kind=process&flowId=${id}&late=true`} />
        <KpiCard icon={Clock3} label={t("avg")} value={p.avg == null ? "—" : duration(p.avg)} sub={t("completedIn", { n: p.completed })} info={t("avgInfo")} infoLabel={t("info")}
          delta={change == null ? undefined : t(change > 0 ? "slower" : "faster", { pct: format.number(Math.abs(change), { style: "percent" }) })} />
        <KpiCard icon={CheckCheck} tone="success" label={t("onTime")} value={format.number(done ? 1 - doneLate / done : 0, { style: "percent" })} sub={t("answered", { n: done })} info={t("onTimeInfo")} infoLabel={t("info")} unavailable={done ? undefined : t("noDone")} />
      </div>
      {p.slowest && hot && <p className="mb-4 flex items-start gap-2.5 rounded-ax border border-ax-warning/40 bg-ax-warning/10 px-4 py-3 text-sm"><Hourglass aria-hidden className="mt-0.5 size-4 flex-none text-ax-warning" />
        <span>{t("bottleneck", { step: p.slowest.name ?? "—", pct: format.number(p.slowest.share, { style: "percent" }), n: p.slowest.open })}</span></p>}
      <section className={`${card} mb-6 p-3`}><FlowDiagram xml={p.xml} marks={marks} notes={notes} label={p.name} tall /><p className="px-2 pb-1 pt-3 text-xs text-ax-muted">{t("legend")}</p></section>
      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
        <section><h3 className="mb-3 font-semibold">{t("steps")}</h3>{steps.length ? <StepTable steps={steps} hot={hot} /> : <Empty>{t("noData")}</Empty>}</section>
        <section><h3 className="mb-3 font-semibold">{t("owners")}</h3>
          {!p.owners.length ? <Empty>{t("noOwners")}</Empty> : <ul className={`${card} divide-y divide-ax-border`}>{p.owners.map((o, i) => (
            <li key={i} className="flex items-center justify-between gap-3 px-5 py-3 text-sm"><div className="min-w-0"><p className="truncate font-medium">{o.external ? t("requester") : o.name ? (o.team ? t("team", { name: o.name }) : o.name) : o.role ? t("anyone", { role: tr(o.role) }) : "—"}</p>
              <p className="text-xs text-ax-muted">{t("oldest", { when: format.relativeTime(new Date(o.oldest), now) })}</p></div>
              <p className="flex-none text-right tabular-nums"><span className="font-semibold">{t("tasksN", { n: o.open })}</span>{o.late > 0 && <span className="block text-xs text-ax-danger">{t("lateN", { n: o.late })}</span>}</p></li>))}</ul>}
        </section>
      </div>
    </>
  );
}

function StepTable({ steps, hot }: { steps: StepStat[]; hot: string | null }) {
  const t = useTranslations("flow.insights");
  const format = useFormatter();
  const duration = useDuration();
  const time = (v: number | null) => (v == null ? "—" : duration(v));
  return (
    <div className={`${card} overflow-x-auto`}>
      <table className="w-full min-w-[620px] text-sm">
        <thead className="text-xs text-ax-muted"><tr className="border-b border-ax-border">
          <th scope="col" className="px-5 py-2.5 text-left font-medium">{t("step")}</th><th scope="col" className="w-40 px-3 py-2.5 text-left font-medium">{t("share")}</th>
          {(["avg", "p90", "open", "late", "answers"] as const).map((k) => <th key={k} scope="col" title={k === "p90" ? t("p90Info") : undefined} className="px-3 py-2.5 text-right font-medium last:pr-5">{t(k)}</th>)}</tr></thead>
        <tbody>{steps.map((s) => (
          <tr key={s.nodeId} className="border-b border-ax-border last:border-0">
            <th scope="row" className="px-5 py-3 text-left font-medium">{s.name ?? "—"}{s.nodeId === hot && <span className="ml-2 whitespace-nowrap text-xs font-normal text-ax-warning">{t("hot")}</span>}</th>
            <td className="px-3 py-3"><span className="flex items-center gap-2"><span aria-hidden className="h-2 flex-1 overflow-hidden rounded bg-ax-surface-3"><span className="block h-full rounded bg-ax-info" style={{ width: `${Math.max(s.share * 100, 1)}%` }} /></span><span className="w-10 text-right tabular-nums text-ax-muted">{format.number(s.share, { style: "percent" })}</span></span></td>
            <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums">{time(s.avg)}</td><td className="whitespace-nowrap px-3 py-3 text-right tabular-nums">{time(s.p90)}</td>
            <td className="px-3 py-3 text-right tabular-nums">{format.number(s.open)}</td><td className={`px-3 py-3 text-right tabular-nums ${s.late ? "font-semibold text-ax-danger" : ""}`}>{format.number(s.late)}</td><td className="px-3 py-3 pr-5 text-right tabular-nums">{format.number(s.done)}</td>
          </tr>))}</tbody>
      </table>
    </div>
  );
}
