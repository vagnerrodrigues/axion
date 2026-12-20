"use client";

import { ChartColumn, ChartPie, Inbox } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { DonutChart } from "@/components/charts/DonutChart";
import { LineChart } from "@/components/charts/LineChart";
import { Card, EmptyState, PanelHeader } from "@/components/ui/primitives";
import { PRIORITIES, type Cockpit } from "@/lib/desk/api";

const PERIODS = [7, 30, 90] as const;

/** Abertos x resolvidos por dia, com 7/30/90 dias. Laranja = abertos, cinza = resolvidos. */
export function EvolutionPanel({ history }: { history: Cockpit["history"] }) {
  const t = useTranslations("desk.cockpit");
  const format = useFormatter();
  const [days, setDays] = useState<(typeof PERIODS)[number]>(7);
  const slice = history.slice(-days);
  const opened = slice.reduce((s, d) => s + d.opened, 0), closed = slice.reduce((s, d) => s + d.closed, 0);
  const date = (s: string) => new Date(`${s}T12:00:00`);
  const labels = slice.map((d) => format.dateTime(date(d.day), { day: "2-digit", month: "2-digit" }));
  const full = slice.map((d) => format.dateTime(date(d.day), { weekday: "short", day: "numeric", month: "short" }));

  return (
    <Card className="flex flex-col p-5">
      <PanelHeader icon={ChartColumn} title={t("evolution")} action={
        <div role="radiogroup" aria-label={t("period")} className="flex rounded-full border border-ax-border bg-ax-bg/40 p-0.5">
          {PERIODS.map((p) => (
            <button key={p} type="button" role="radio" aria-checked={days === p} onClick={() => setDays(p)}
              className={`h-7 min-w-11 rounded-full px-3 text-xs font-semibold tabular-nums transition-colors duration-150 ease-ax ${
                days === p ? "bg-ax-accent text-ax-accent-contrast" : "text-ax-muted hover:text-ax-text"}`}>
              {t("days", { n: p })}
            </button>
          ))}
        </div>
      } />
      <div className="mb-3 mt-4 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-ax-muted">
        <Legend color="var(--ax-chart-1)" label={t("opened")} value={opened} />
        <Legend color="var(--ax-chart-2)" label={t("closed")} value={closed} />
      </div>
      {opened + closed === 0 ? (
        <EmptyState icon={Inbox} title={t("evolutionEmpty")} body={t("evolutionEmptyBody")} />
      ) : (
        <LineChart ariaLabel={t("evolutionAria", { n: days })} dayHeader={t("day")} labels={labels} tooltipLabels={full} height={232}
          series={[
            { key: "closed", label: t("closed"), color: "var(--ax-chart-2)", values: slice.map((d) => d.closed) },
            { key: "opened", label: t("opened"), color: "var(--ax-chart-1)", values: slice.map((d) => d.opened) },
          ]} />
      )}
    </Card>
  );
}

function Legend({ color, label, value }: { color: string; label: string; value: number }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span className="size-2 rounded-full" style={{ background: color }} />
      {label}<b className="font-semibold tabular-nums text-ax-text">{value}</b>
    </span>
  );
}

const PRIORITY_COLOR = {
  critical: "var(--ax-priority-critical)", high: "var(--ax-priority-high)",
  medium: "var(--ax-priority-medium)", low: "var(--ax-priority-low)",
} as const;

/** Chamados ativos por prioridade: rosca com total no centro e legenda com quantidade e %. */
export function PriorityPanel({ byPriority }: { byPriority: Cockpit["tickets"]["byPriority"] }) {
  const t = useTranslations("desk.cockpit");
  const tp = useTranslations("desk.priority");
  const format = useFormatter();
  const [active, setActive] = useState<string | null>(null);
  const total = PRIORITIES.reduce((s, p) => s + byPriority[p], 0);
  const slices = PRIORITIES.map((p) => ({ key: p, label: tp(p), value: byPriority[p], color: PRIORITY_COLOR[p] }));

  return (
    <Card className="flex flex-col p-5">
      <PanelHeader icon={ChartPie} title={t("priorities")} />
      {total === 0 ? (
        <EmptyState icon={Inbox} title={t("prioritiesEmpty")} body={t("prioritiesEmptyBody")} />
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-5 py-4 sm:flex-row sm:justify-around">
          <DonutChart size={168} slices={slices} active={active} onActive={setActive} ariaLabel={t("prioritiesAria", { n: total })}
            center={<span><b className="block text-[30px] font-semibold leading-none tabular-nums">{total}</b><span className="mt-1 block text-xs text-ax-muted">{t("activeTotal")}</span></span>} />
          <ul className="w-full max-w-60 flex-1 space-y-1">
            {slices.map((s) => (
              <li key={s.key}>
                <button type="button" onPointerEnter={() => setActive(s.key)} onPointerLeave={() => setActive(null)}
                  onFocus={() => setActive(s.key)} onBlur={() => setActive(null)}
                  className={`grid w-full grid-cols-[10px_1fr_auto_40px] items-center gap-2.5 rounded-ax-sm px-2 py-1.5 text-left text-sm transition-colors duration-150 ${
                    active === s.key ? "bg-ax-surface-2" : ""}`}>
                  <span className="size-2.5 rounded-full" style={{ background: s.color }} />
                  <span className="text-ax-text/90">{s.label}</span>
                  <span className="font-semibold tabular-nums">{s.value}</span>
                  <span className="text-right text-xs tabular-nums text-ax-muted">{format.number(s.value / total, { style: "percent" })}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}
