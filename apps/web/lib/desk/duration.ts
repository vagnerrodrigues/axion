/**
 * Tempo trabalhado digitado pelo consultor: "1h30", "1h 30min", "1:30", "45min", "2h", "1,5h", "1.5" (horas)
 * ou "90" (minutos). Devolve minutos inteiros, ou null se não der para entender.
 */
export const MAX_ENTRY_MINUTES = 24 * 60;

export function parseDuration(raw: string): number | null {
  const s = raw.trim().toLowerCase().replace(/\s+/g, "");
  if (!s) return null;
  let m: RegExpExecArray | null;
  if ((m = /^(\d{1,2}):([0-5]\d)$/.exec(s))) return valid(Number(m[1]) * 60 + Number(m[2]));
  if ((m = /^(\d+(?:[.,]\d+)?)h(?:(\d{1,3})(?:m|min)?)?$/.exec(s)))
    return valid(Math.round(Number(m[1]!.replace(",", ".")) * 60) + (m[2] ? Number(m[2]) : 0));
  if ((m = /^(\d{1,4})(?:m|min)$/.exec(s))) return valid(Number(m[1]));
  if ((m = /^(\d+[.,]\d+)$/.exec(s))) return valid(Math.round(Number(m[1]!.replace(",", ".")) * 60));
  if ((m = /^(\d{1,4})$/.exec(s))) return valid(Number(m[1]));
  return null;
}

const valid = (n: number) => (Number.isFinite(n) && n >= 1 && n <= MAX_ENTRY_MINUTES ? n : null);

/** 90 -> "1h30min"; 45 -> "45min"; 120 -> "2h". Unidades h/min são universais nos três idiomas. */
export function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60), m = minutes % 60;
  if (!h) return `${m}min`;
  return m ? `${h}h${String(m).padStart(2, "0")}min` : `${h}h`;
}

/** Totais para resumos: "12h05min" mesmo acima de 24h; zero vira "0h". */
export function formatTotal(minutes: number): string {
  return minutes <= 0 ? "0h" : formatDuration(minutes);
}
