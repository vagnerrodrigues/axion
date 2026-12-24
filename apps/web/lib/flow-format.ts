/** Código de falha da etapa separado do número variável: "http_503" vira ["http", "503"]. */
export function splitError(code: string): [key: string, detail: string] {
  const http = /^http_(\d{3})$/.exec(code);
  if (http) return ["http", http[1]!];
  if (["ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT", "EHOSTUNREACH", "timeout"].includes(code)) return ["unreachable", code];
  if (code.startsWith("ai_") && !["ai_refused", "ai_quota", "ai_disabled"].includes(code)) return ["ai_failed", code.slice(3)];
  return [code, code];
}

/** Duração entre dois instantes, na maior unidade que faz sentido. */
export function took(from: string, to: string): { unit: "second" | "minute" | "hour" | "day"; value: number } {
  const s = Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000));
  if (s < 60) return { unit: "second", value: s };
  if (s < 3600) return { unit: "minute", value: Math.round(s / 60) };
  if (s < 172_800) return { unit: "hour", value: Math.round(s / 3600) };
  return { unit: "day", value: Math.round(s / 86_400) };
}
