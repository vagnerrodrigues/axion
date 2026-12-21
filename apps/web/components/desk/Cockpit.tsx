"use client";

import { CircleCheck, Clock, Headset, Star, TriangleAlert, Zap } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { EvolutionPanel, PriorityPanel } from "@/components/dashboard/Analytics";
import { DashboardHeader } from "@/components/dashboard/DashboardHeader";
import { KpiCard, KpiSkeleton } from "@/components/dashboard/KpiCard";
import { AttentionPanel, TopClientsPanel } from "@/components/dashboard/Operations";
import { Card, Delta, Skeleton } from "@/components/ui/primitives";
import { Link } from "@/i18n/navigation";
import { api, type Cockpit as Data } from "@/lib/desk/api";
import { useMe } from "./AppShell";

/** Variação relativa; sem base (zero ou ausente) não há comparação honesta. */
const rel = (cur: number | null | undefined, prev: number | null | undefined) =>
  cur == null || prev == null || prev === 0 ? null : (cur - prev) / prev;

/**
 * Tela inicial (dashboard): situação da operação agora. Dados de /v1/insights/cockpit,
 * atualizados a cada minuto. Nada aqui é simulado: sem fonte, o indicador mostra "sem dados".
 */
export function Cockpit() {
  const t = useTranslations("desk.cockpit");
  const me = useMe();
  const [d, setD] = useState<Data | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () => api.get<Data>("insights/cockpit").then((r) => { if (alive) { setD(r); setFailed(false); } }, () => alive && setFailed(true));
    void load();
    const id = setInterval(load, 60_000);
    return () => { alive = false; clearInterval(id); };
  }, []);

  return (
    <main className="@container relative mx-auto w-full max-w-[1480px] overflow-x-clip px-4 pb-10 pt-6 sm:px-6 lg:px-8 lg:pt-8">
      <DashboardHeader name={me.identity.name.split(" ")[0]!} data={d} />

      {failed && !d && (
        <p role="alert" className="mb-4 flex items-center gap-3 rounded-ax-lg border border-ax-danger/30 bg-ax-danger/10 px-4 py-3 text-sm">
          <TriangleAlert aria-hidden className="size-4 text-ax-danger" />{t("error")}
          <button type="button" className="ml-auto text-xs underline underline-offset-2" onClick={() => location.reload()}>{t("retry")}</button>
        </p>
      )}

      {!d ? <DashboardSkeleton /> : (
        <div className="ax-enter space-y-5">
          {d.tickets.total === 0 && d.clients.total === 0 && <FirstSteps />}
          <Kpis d={d} />
          <div className="grid grid-cols-1 gap-5 @min-[800px]:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
            <EvolutionPanel history={d.history} />
            <PriorityPanel byPriority={d.tickets.byPriority} />
          </div>
          <div className="grid grid-cols-1 gap-5 @min-[900px]:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
            <AttentionPanel items={d.attention} />
            <TopClientsPanel clients={d.topClients} />
          </div>
        </div>
      )}
    </main>
  );
}

function Kpis({ d }: { d: Data }) {
  const t = useTranslations("desk.cockpit");
  const format = useFormatter();
  const h = d.history;
  const today = h.at(-1), yesterday = h.at(-2);
  const last14 = h.slice(-14);
  const hours = (n: number) => format.number(n, { maximumFractionDigits: n < 10 ? 1 : 0 });
  const dur = (min: number) => {
    const m = Math.round(min);
    if (m >= 1440) return t("duration.dh", { d: Math.floor(m / 1440), h: Math.round((m % 1440) / 60) });
    if (m >= 60) return t("duration.hm", { h: Math.floor(m / 60), m: m % 60 });
    return t("duration.m", { m });
  };
  const atRisk = d.tickets.breached + d.tickets.dueSoon;
  const csat = d.csat;
  const infoLabel = t("kpi.about");

  return (
    <section aria-label={t("kpis")} className="grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3 @min-[1200px]:grid-cols-6">
      <KpiCard tone="accent" icon={Headset} href="/tickets" label={t("open")} value={d.tickets.open} infoLabel={infoLabel}
        info={t("kpi.openInfo")} sub={t("unassigned", { n: d.tickets.unassigned })}
        delta={<Delta stacked onAccent value={rel(today?.backlog, yesterday?.backlog)} good="down" label={t("vsYesterday")} />}
        trend={last14.map((x) => x.backlog ?? 0)} trendLabel={t("kpi.backlogTrend")} />
      <KpiCard tone={d.tickets.breached ? "danger" : atRisk ? "warning" : "success"} icon={TriangleAlert} href="/tickets"
        label={t("atRisk")} value={atRisk} infoLabel={infoLabel} info={t("kpi.atRiskInfo")}
        sub={t("atRiskSub", { b: d.tickets.breached, s: d.tickets.dueSoon })} />
      <KpiCard tone="success" icon={CircleCheck} label={t("closedToday")} value={d.tickets.closedToday} infoLabel={infoLabel}
        info={t("kpi.closedInfo")} sub={t("month", { n: d.tickets.closedMonth })}
        delta={<Delta stacked value={rel(today?.closed, yesterday?.closed)} good="up" label={t("vsYesterday")} />}
        trend={last14.map((x) => x.closed)} trendLabel={t("kpi.closedTrend")} />
      <KpiCard icon={Clock} label={t("avgResolution")} infoLabel={infoLabel} info={t("kpi.avgInfo")}
        value={d.resolution.avgMinutes != null ? dur(d.resolution.avgMinutes) : null}
        unavailable={d.resolution.avgMinutes == null ? t("avgEmpty") : undefined}
        sub={t("resolved30", { n: d.resolution.resolved })}
        delta={<Delta stacked value={rel(d.resolution.avgMinutes, d.resolution.prevAvgMinutes)} good="down" label={t("vsPrev30")} />} />
      <KpiCard tone="warning" icon={Star} label={t("csat")} infoLabel={infoLabel} info={t("kpi.csatInfo")}
        value={csat.positive != null ? format.number(csat.positive, { style: "percent" }) : null}
        unavailable={csat.rated === 0 ? t("csatEmpty") : undefined}
        sub={csat.average != null ? t("csatSub", { n: csat.rated, avg: format.number(csat.average, { maximumFractionDigits: 1 }) }) : undefined}
        delta={<Delta stacked value={csat.positive != null && csat.prevPositive != null && csat.prevRated > 0 ? csat.positive - csat.prevPositive : null} format="pp" good="up" label={t("vsPrev30")} />} />
      <KpiCard icon={Zap} label={t("hoursMonth2")} infoLabel={infoLabel} info={t("kpi.hoursInfo")}
        value={`${hours(d.hours.month)} h`} sub={t("billable", { h: hours(d.hours.monthBillable) })}
        delta={<Delta stacked value={rel(d.hours.month, d.hours.prevMonthToDate)} good="neutral" label={t("vsPrevMonth")} />}
        trend={last14.map((x) => x.hours)} trendLabel={t("kpi.hoursTrend")} />
    </section>
  );
}

function DashboardSkeleton() {
  return (
    <div className="space-y-5" aria-busy="true">
      <div className="grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3 @min-[1200px]:grid-cols-6">
        {Array.from({ length: 6 }, (_, i) => <KpiSkeleton key={i} />)}
      </div>
      <div className="grid grid-cols-1 gap-5 @min-[800px]:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <Card className="p-5"><Skeleton className="h-5 w-48" /><Skeleton className="mt-6 h-[232px] w-full" /></Card>
        <Card className="p-5"><Skeleton className="h-5 w-32" /><div className="mt-6 flex items-center gap-6"><Skeleton className="size-44 rounded-full" /><div className="flex-1 space-y-3">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-4 w-full" />)}</div></div></Card>
      </div>
      <div className="grid grid-cols-1 gap-5 @min-[900px]:grid-cols-2">
        {[0, 1].map((k) => (
          <Card key={k} className="space-y-4 p-5"><Skeleton className="h-5 w-40" />{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-9 w-full" />)}</Card>
        ))}
      </div>
    </div>
  );
}

function FirstSteps() {
  const t = useTranslations("desk.cockpit.steps");
  const items = [["client", "/clients"], ["ticket", "/tickets"], ["sla", "/sla"]] as const;
  return (
    <Card className="p-5" aria-label={t("title")}>
      <h2 className="mb-4 text-[15px] font-semibold">{t("title")}</h2>
      <ol className="grid gap-3 md:grid-cols-3">
        {items.map(([k, href], i) => (
          <li key={k}>
            <Link href={href} className="flex gap-3 rounded-ax-lg border border-ax-border p-3 text-sm transition-colors duration-200 hover:border-ax-accent/60 hover:bg-ax-surface-2">
              <span className="grid size-7 flex-none place-items-center rounded-full bg-ax-accent/15 text-xs font-bold text-ax-accent">{i + 1}</span>
              <span><b className="block font-medium">{t(`${k}.title`)}</b><span className="text-xs text-ax-muted">{t(`${k}.body`)}</span></span>
            </Link>
          </li>
        ))}
      </ol>
    </Card>
  );
}
