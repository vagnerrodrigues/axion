/** Contrato e formatação dos painéis de indicadores (API /v1/dashboards). */
export type Unit = "count" | "percent" | "minutes" | "hours" | "score" | "nps";
export type Dim = "day" | "week" | "month" | "team" | "assignee" | "client" | "type" | "priority" | "status" | "channel" | "category";
export type WidgetType = "number" | "line" | "bar" | "table";
export type PeriodKey = "7d" | "30d" | "90d" | "month" | "prev_month" | "12m" | "custom";
export type StaffRole = "admin" | "manager" | "coordinator" | "technician";

export const PERIODS: PeriodKey[] = ["7d", "30d", "90d", "month", "prev_month", "12m", "custom"];
export const STAFF_ROLES: StaffRole[] = ["admin", "manager", "coordinator", "technician"];
export const TIME_DIMS: Dim[] = ["day", "week", "month"];
export const GROUPS = ["volume", "sla", "people", "satisfaction", "ai"] as const;

export interface MetricInfo { key: string; group: (typeof GROUPS)[number]; unit: Unit; dims: Dim[]; good: "up" | "down" | "neutral"; snapshot: boolean; available: boolean }
export interface Widget { id: string; type: WidgetType; metric: string; groupBy: Dim | null; title?: string; width: number }
export interface Filters { period: PeriodKey; from?: string; to?: string; teamId?: string; clientId?: string; typeId?: string; priority?: string }
export interface Dashboard {
  id: string; template: string | null; name: string; description: string; visibility: "private" | "shared" | "org";
  widgets: Widget[]; filters: Filters; ownerName: string | null; mine: boolean; canEdit: boolean;
  teamIds: string[]; roles: StaffRole[]; defaultFor: StaffRole[];
}
export interface Point { key: string; label: string | null; value: number | null; n: number }
export interface MetricData { available: boolean; total: number | null; n: number; rows: Point[]; previous: number | null; period: { fromDay: string; toDay: string } }

/** Só o que tem valor vai para a consulta; datas só no período personalizado. */
export function queryOf(filters: Filters, metric: string, groupBy: Dim | null) {
  const { from, to, ...rest } = filters;
  const all = { ...rest, ...(filters.period === "custom" ? { from, to } : {}), metric, ...(groupBy ? { groupBy } : {}) };
  return new URLSearchParams(Object.entries(all).filter((e): e is [string, string] => !!e[1])).toString();
}

/** Período personalizado só consulta com as duas datas em ordem. */
export const periodReady = (f: Filters) => f.period !== "custom" || (!!f.from && !!f.to && f.from <= f.to);

export function duration(minutes: number) {
  const m = Math.round(minutes);
  if (m < 60) return `${m}min`;
  if (m < 1440) return `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}min` : ""}`;
  const h = Math.round(m / 60);
  return `${Math.floor(h / 24)}d${h % 24 ? ` ${h % 24}h` : ""}`;
}

export function formatValue(v: number | null, unit: Unit, locale: string) {
  if (v == null) return "—";
  const n = (x: number, digits = 1) => new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(x);
  if (unit === "percent") return `${n(v)}%`;
  if (unit === "minutes") return duration(v);
  if (unit === "hours") return `${n(v)} h`;
  if (unit === "score") return n(v, 2);
  if (unit === "nps") return `${v > 0 ? "+" : ""}${n(v, 0)}`;
  return n(v, 0);
}

export function toCsv(head: string[], rows: (string | number)[][]) {
  // Célula que começa com = + - @ viraria fórmula na planilha.
  const cell = (v: string | number) => {
    const s = typeof v === "string" && /^[=+\-@]/.test(v) ? `'${v}` : String(v);
    return /[";\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return [head, ...rows].map((r) => r.map(cell).join(";")).join("\n");
}
