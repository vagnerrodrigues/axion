/**
 * Cálculo de prazos de SLA em minutos úteis.
 * Sem calendário = 24x7. Com calendário: conta só os intervalos de atendimento do dia da semana,
 * no fuso do calendário, pulando feriados.
 */
export type WeekHours = Partial<Record<"mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun", [string, string][]>>;

export interface Calendar {
  timezone: string;
  hours: WeekHours;
  /** Datas YYYY-MM-DD sem atendimento. */
  holidays: string[];
}

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const MINUTE = 60_000;

const formats = new Map<string, Intl.DateTimeFormat>();
/** Criar o formatador é a parte cara: um por fuso. */
function formatOf(timeZone: string) {
  let f = formats.get(timeZone);
  if (!f) formats.set(timeZone, f = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short",
  }));
  return f;
}

/** Partes de data/hora locais de um instante em um fuso IANA. */
function localParts(at: Date, timeZone: string) {
  const f = formatOf(timeZone);
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    minuteOfDay: Number(p.hour) * 60 + Number(p.minute),
    weekday: String(p.weekday).toLowerCase().slice(0, 3) as (typeof DAYS)[number],
  };
}

/** Instante UTC de uma data local + minuto do dia no fuso (resolve offset, inclusive horário de verão). */
function zonedInstant(date: string, minuteOfDay: number, timeZone: string): Date {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const guess = Date.UTC(y, m - 1, d, Math.floor(minuteOfDay / 60), minuteOfDay % 60);
  // Ajusta pelo offset do fuso no instante estimado (duas passadas cobrem a troca de horário).
  let ts = guess;
  for (let i = 0; i < 2; i++) {
    const lp = localParts(new Date(ts), timeZone);
    const [ly, lm, ld] = lp.date.split("-").map(Number) as [number, number, number];
    const asUtc = Date.UTC(ly, lm - 1, ld, Math.floor(lp.minuteOfDay / 60), lp.minuteOfDay % 60);
    ts += guess - asUtc;
  }
  return new Date(ts);
}

const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return h * 60 + m;
};

function nextDate(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** Soma `minutes` minutos úteis a partir de `start`. */
export function addBusinessMinutes(start: Date, minutes: number, calendar?: Calendar | null): Date {
  if (minutes <= 0) return new Date(start);
  if (!calendar) return new Date(start.getTime() + minutes * MINUTE);
  const holidays = new Set(calendar.holidays);
  let remaining = minutes;
  let { date, minuteOfDay } = localParts(start, calendar.timezone);
  for (let guard = 0; guard < 3660; guard++) {
    const weekday = localParts(zonedInstant(date, 12 * 60, calendar.timezone), calendar.timezone).weekday;
    const windows = holidays.has(date) ? [] : (calendar.hours[weekday] ?? []);
    for (const [from, to] of windows) {
      const a = Math.max(toMin(from), minuteOfDay);
      const b = toMin(to);
      if (b <= a) continue;
      if (b - a >= remaining) return zonedInstant(date, a + remaining, calendar.timezone);
      remaining -= b - a;
    }
    date = nextDate(date);
    minuteOfDay = 0;
  }
  throw new Error("calendário sem horário de atendimento");
}

/**
 * Relógio de minutos úteis para muitas medições no mesmo intervalo: monta as janelas de atendimento uma vez.
 * Só mede dentro de [from, to]. Sem calendário, tempo corrido.
 */
export function businessClock(from: Date, to: Date, calendar?: Calendar | null): (a: Date, b: Date) => number {
  if (!calendar) return (a, b) => Math.max(0, b.getTime() - a.getTime()) / MINUTE;
  const holidays = new Set(calendar.holidays);
  const last = localParts(to, calendar.timezone).date;
  const windows: { open: number; close: number; before: number }[] = [];
  let sum = 0;
  for (let { date } = localParts(from, calendar.timezone); date <= last; date = nextDate(date)) {
    if (holidays.has(date)) continue;
    const weekday = DAYS[new Date(`${date}T12:00:00Z`).getUTCDay()]!;
    for (const [o, c] of calendar.hours[weekday] ?? []) {
      const open = zonedInstant(date, toMin(o), calendar.timezone).getTime(), close = zonedInstant(date, toMin(c), calendar.timezone).getTime();
      windows.push({ open, close, before: sum });
      sum += close - open;
    }
  }
  /** Tempo útil acumulado do começo até o instante. */
  const until = (at: number) => {
    let lo = 0, hi = windows.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (windows[mid]!.open <= at) lo = mid + 1; else hi = mid; }
    const w = windows[lo - 1];
    return w ? w.before + Math.min(at, w.close) - w.open : 0;
  };
  return (a, b) => Math.max(0, until(b.getTime()) - until(a.getTime())) / MINUTE;
}

/** Minutos úteis entre dois instantes (0 se `to` não vem depois). Sem calendário, tempo corrido. */
export function businessMinutesBetween(from: Date, to: Date, calendar?: Calendar | null): number {
  return to <= from ? 0 : businessClock(from, to, calendar)(from, to);
}

export interface SlaTarget {
  firstResponseMinutes: number;
  resolutionMinutes: number;
}

export function computeDueDates(createdAt: Date, target: SlaTarget | null, calendar?: Calendar | null) {
  if (!target) return { firstResponseDueAt: null, resolutionDueAt: null };
  return {
    firstResponseDueAt: addBusinessMinutes(createdAt, target.firstResponseMinutes, calendar),
    resolutionDueAt: addBusinessMinutes(createdAt, target.resolutionMinutes, calendar),
  };
}
