"use client";

import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { LineChart } from "@/components/charts/LineChart";
import { Delta, Skeleton } from "@/components/ui/primitives";
import { api } from "@/lib/desk/api";
import { formatValue, periodReady, queryOf, TIME_DIMS, toCsv, type Filters, type MetricData, type MetricInfo, type Point, type Widget } from "@/lib/insights";

/** Um quadro do painel: busca o próprio dado, com o papel de quem está olhando. */
export function WidgetBody({ widget, metric, filters, title }: { widget: Widget; metric: MetricInfo; filters: Filters; title: string }) {
  const t = useTranslations("insights");
  const [state, setState] = useState<{ q: string; data?: MetricData; failed?: boolean }>({ q: "" });
  const [retry, setRetry] = useState(0);
  const q = queryOf(filters, metric.key, widget.type === "number" ? null : widget.groupBy);
  const ready = periodReady(filters);

  useEffect(() => {
    if (!ready) return;
    let alive = true;
    api.get<MetricData>(`dashboards/data?${q}`).then((data) => alive && setState({ q, data }), () => alive && setState({ q, failed: true }));
    return () => { alive = false; };
  }, [q, ready, retry]);

  const note = (text: string) => <p className="grid flex-1 place-items-center py-6 text-center text-xs text-ax-muted">{text}</p>;
  if (!ready) return note(t("pickDates"));
  if (state.q !== q) return <Skeleton className="min-h-20 flex-1 rounded-ax" />;
  if (state.failed || !state.data) return (
    <button type="button" className="flex-1 py-6 text-xs text-ax-danger underline" onClick={() => { setState({ q: "" }); setRetry(retry + 1); }}>{t("loadError")}</button>
  );
  const d = state.data;
  if (!d.available) return note(t("notCollected"));
  if (widget.type === "number") return <Big data={d} metric={metric} />;
  if (!d.rows.some((r) => r.value != null && (r.value !== 0 || metric.unit !== "count"))) return note(t("noData"));
  return <Series widget={widget} metric={metric} data={d} title={title} />;
}

function Big({ data, metric }: { data: MetricData; metric: MetricInfo }) {
  const t = useTranslations("insights");
  const locale = useLocale();
  const { total, previous, n } = data;
  // Percentual e NPS comparam em pontos; o resto em variação relativa.
  const points = metric.unit === "percent";
  const delta = total == null || previous == null || metric.unit === "nps" ? null : points ? (total - previous) / 100 : previous ? (total - previous) / Math.abs(previous) : null;
  return (
    <div className="flex flex-1 flex-col justify-end gap-1">
      <p className="text-3xl font-semibold tracking-tight tabular-nums">{formatValue(total, metric.unit, locale)}</p>
      <p className="flex min-h-4 flex-wrap items-center gap-2 text-xs text-ax-muted">
        <Delta value={delta} good={metric.good} format={points ? "pp" : "pct"} label={t("vsPrevious")} />
        {metric.snapshot ? t("now") : metric.unit !== "count" && metric.unit !== "hours" ? t("sample", { n }) : null}
      </p>
    </div>
  );
}

/** Nome de cada linha: o que vem do banco, ou a tradução da chave (prioridade, status, canal, tipo padrão). */
export function useRowLabel() {
  const t = useTranslations("insights");
  const format = useFormatter();
  const tp = useTranslations("desk.priority");
  const ts = useTranslations("desk.status");
  return (r: Point, dim: Widget["groupBy"]) => {
    if (r.label) return r.label;
    if (r.key === "none") return t("none");
    if (dim === "day" || dim === "week") return format.dateTime(new Date(`${r.key}T12:00:00Z`), { day: "2-digit", month: "2-digit", timeZone: "UTC" });
    if (dim === "month") return format.dateTime(new Date(`${r.key}T12:00:00Z`), { month: "short", year: "2-digit", timeZone: "UTC" });
    if (dim === "priority") return tp(r.key as never);
    if (dim === "status") return ts(r.key as never);
    if (dim === "channel") return t(`channels.${r.key}` as never);
    if (dim === "type" && t.has(`types.${r.key}` as never)) return t(`types.${r.key}` as never);
    return r.key;
  };
}

function Series({ widget, metric, data, title }: { widget: Widget; metric: MetricInfo; data: MetricData; title: string }) {
  const t = useTranslations("insights");
  const locale = useLocale();
  const label = useRowLabel();
  const dim = widget.groupBy!;
  const show = (v: number | null) => formatValue(v, metric.unit, locale);
  // Intervalo sem dado em média/percentual some do gráfico (zero mentiria).
  const rows = data.rows.filter((r) => r.value != null);
  const name = t(`metrics.${metric.key}` as never);
  const dimName = t(`dims.${dim}` as never);
  // NPS vai de -100 a 100: a linha parte do zero, então vira barra.
  if (widget.type === "line" && metric.unit !== "nps") {
    return <LineChart height={200} ariaLabel={title} dayHeader={dimName} format={show}
      labels={rows.map((r) => label(r, dim))} series={[{ key: metric.key, label: name, color: "var(--ax-chart-1)", values: rows.map((r) => r.value!) }]} />;
  }
  if (widget.type === "table") {
    const csv = () => {
      const url = URL.createObjectURL(new Blob([`\ufeff${toCsv([dimName, name, t("base")], data.rows.map((r) => [label(r, dim), r.value ?? "", r.n]))}`], { type: "text/csv;charset=utf-8" }));
      Object.assign(document.createElement("a"), { href: url, download: `${metric.key}-${dim}.csv` }).click();
      URL.revokeObjectURL(url);
    };
    return (
      <div className="min-w-0 flex-1">
        <div className="max-h-72 overflow-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">{title}</caption>
            <thead className="sticky top-0 bg-ax-surface text-xs text-ax-muted"><tr className="border-b border-ax-border">
              <th scope="col" className="py-1.5 text-left font-medium">{dimName}</th><th scope="col" className="py-1.5 text-right font-medium">{name}</th>
              <th scope="col" className="py-1.5 pl-3 text-right font-medium">{t("base")}</th>
            </tr></thead>
            <tbody className="divide-y divide-ax-border">{data.rows.map((r) => (
              <tr key={r.key}><th scope="row" className="py-1.5 pr-2 text-left font-normal">{label(r, dim)}</th>
                <td className="py-1.5 text-right font-semibold tabular-nums">{show(r.value)}</td>
                <td className="py-1.5 pl-3 text-right tabular-nums text-ax-muted">{r.n}</td></tr>
            ))}</tbody>
          </table>
        </div>
        <button type="button" onClick={csv} className="mt-2 inline-flex items-center gap-1.5 text-xs text-ax-muted hover:text-ax-text"><Download aria-hidden className="size-3.5" />{t("csv")}</button>
      </div>
    );
  }
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.value!)));
  const shown = TIME_DIMS.includes(dim) ? rows.slice(-31) : rows.slice(0, 12);
  return (
    <ul className="max-h-72 flex-1 space-y-2.5 overflow-auto pr-1">
      {shown.map((r) => (
        <li key={r.key} className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)_auto] items-center gap-3 text-sm" title={`${label(r, dim)}: ${show(r.value)}`}>
          <span className="truncate text-ax-muted">{label(r, dim)}</span>
          <span aria-hidden className="h-2.5 rounded-r-[4px] bg-ax-surface-3"><span className={`block h-full rounded-r-[4px] ${r.value! < 0 ? "bg-ax-danger" : "bg-ax-accent"}`} style={{ width: `${(Math.abs(r.value!) / max) * 100}%` }} /></span>
          <b className="text-right font-semibold tabular-nums">{show(r.value)}</b>
        </li>
      ))}
    </ul>
  );
}
