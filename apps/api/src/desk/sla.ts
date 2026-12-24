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

/** Partes de data/hora locais de um instante em um fuso IANA. */
function localParts(at: Date, timeZone: string) {
  const f = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short",
  });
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

/** Minutos úteis entre dois instantes (0 se `to` não vem depois). Sem calendário, tempo corrido. */
export function businessMinutesBetween(from: Date, to: Date, calendar?: Calendar | null): number {
  if (to <= from) return 0;
  if (!calendar) return (to.getTime() - from.getTime()) / MINUTE;
  const holidays = new Set(calendar.holidays);
  const last = localParts(to, calendar.timezone).date;
  let total = 0;
  for (let { date } = localParts(from, calendar.timezone); date <= last; date = nextDate(date)) {
    if (holidays.has(date)) continue;
    const weekday = DAYS[new Date(`${date}T12:00:00Z`).getUTCDay()]!;
    for (const [open, close] of calendar.hours[weekday] ?? []) {
      const a = Math.max(zonedInstant(date, toMin(open), calendar.timezone).getTime(), from.getTime());
      const b = Math.min(zonedInstant(date, toMin(close), calendar.timezone).getTime(), to.getTime());
      if (b > a) total += b - a;
    }
  }
  return total / MINUTE;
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
