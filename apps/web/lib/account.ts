import type { Theme } from "@/lib/theme";

export const EVENTS = ["opened", "reply", "status"] as const;
export type NoticeEvent = (typeof EVENTS)[number];
export type NotifyPrefs = Record<NoticeEvent, { portal: boolean; email: boolean }>;
export interface Account {
  name: string; email: string; createdAt: string; mfaEnabled: boolean; mfaAvailable: boolean;
  contact: { phone: string | null; jobTitle: string | null; clientName: string } | null;
  theme: Theme; notifications: NotifyPrefs; emailAvailable: boolean;
}
export interface SessionRow { id: string; userAgent: string | null; ip: string | null; createdAt: string; lastSeenAt: string | null; current: boolean }

/** Navegador e sistema a partir do user-agent, só para a pessoa reconhecer a sessão. */
export function device(ua: string | null): { browser: string; os: string } | null {
  if (!ua) return null;
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : null;
  const os = /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Windows/.test(ua) ? "Windows" : /Mac OS X/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : null;
  return browser && os ? { browser, os } : null;
}

export const PHONE = /^\+?[\d\s().-]{6,30}$/;
