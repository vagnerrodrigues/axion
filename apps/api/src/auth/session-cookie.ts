import type { Request, Response } from "express";

/**
 * Sessão do navegador em cookie httpOnly (o JavaScript da página não lê o token).
 * Integrações e testes continuam podendo usar `Authorization: Bearer`.
 */
export const SESSION_COOKIE = "axion_session";
/** Cabeçalho exigido em escrita autenticada por cookie: força preflight de CORS, então outro site não consegue forjar. */
export const CSRF_HEADER = "x-axion-csrf";

const ttlMs = () => Number(process.env.SESSION_TTL_HOURS ?? 12) * 3_600_000;
// Secure só quando o endereço público é https (o servidor da rede local ainda roda em http).
const secure = () => process.env.COOKIE_SECURE === "true" || (process.env.PUBLIC_URL ?? "").startsWith("https://");

export function readCookie(req: Request, name: string): string | null {
  const raw = req.headers.cookie;
  if (!raw) return null;
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) {
      try { return decodeURIComponent(part.slice(i + 1).trim()); } catch { return null; }
    }
  }
  return null;
}

/** Token da requisição e de onde veio. Bearer tem prioridade. */
export function sessionTokenFrom(req: Request): { token: string; via: "bearer" | "cookie" } | null {
  const header = req.headers.authorization ?? "";
  if (header.startsWith("Bearer ")) {
    const token = header.slice(7).trim();
    return token ? { token, via: "bearer" } : null;
  }
  const c = readCookie(req, SESSION_COOKIE);
  return c ? { token: c, via: "cookie" } : null;
}

export function setSessionCookie(res: Response, token: string, maxAgeMs = ttlMs()) {
  res.cookie(SESSION_COOKIE, token, { httpOnly: true, sameSite: "lax", secure: secure(), path: "/", maxAge: maxAgeMs });
}

export function clearSessionCookie(res: Response) {
  res.clearCookie(SESSION_COOKIE, { httpOnly: true, sameSite: "lax", secure: secure(), path: "/" });
}

/**
 * Sessão de suporte (operador dentro de uma organização, com autorização dela). Fica num cookie à parte, que tem
 * prioridade sobre o da sessão normal: ao sair do modo suporte (ou quando ele expira) a sessão do operador volta.
 */
export const SUPPORT_COOKIE = "axion_support";

/** Tokens candidatos, em ordem: Bearer; ou cookie de suporte e depois o da sessão. */
export function sessionTokensFrom(req: Request): { token: string; via: "bearer" | "cookie"; support?: boolean }[] {
  const header = req.headers.authorization ?? "";
  if (header.startsWith("Bearer ")) {
    const token = header.slice(7).trim();
    return token ? [{ token, via: "bearer" }] : [];
  }
  const out: { token: string; via: "cookie"; support?: boolean }[] = [];
  const s = readCookie(req, SUPPORT_COOKIE);
  if (s) out.push({ token: s, via: "cookie", support: true });
  const c = readCookie(req, SESSION_COOKIE);
  if (c) out.push({ token: c, via: "cookie" });
  return out;
}

export function setSupportCookie(res: Response, token: string, maxAgeMs: number) {
  res.cookie(SUPPORT_COOKIE, token, { httpOnly: true, sameSite: "lax", secure: secure(), path: "/", maxAge: maxAgeMs });
}
export function clearSupportCookie(res: Response) {
  res.clearCookie(SUPPORT_COOKIE, { httpOnly: true, sameSite: "lax", secure: secure(), path: "/" });
}
