/** O que o solicitante pode ligar e desligar. Cada item tem um aviso de verdade por trás (mail/requester-notices). */
export const EVENTS = ["opened", "reply", "status"] as const;
export type NoticeEvent = (typeof EVENTS)[number];
export type NotifyPrefs = Record<NoticeEvent, { portal: boolean; email: boolean }>;

/** Padrão: avisa no portal; e-mail só para quem ligar (a plataforma não passa a escrever para clientes sozinha). */
export const resolvePrefs = (stored: Record<string, { portal?: boolean; email?: boolean }> | null | undefined): NotifyPrefs =>
  Object.fromEntries(EVENTS.map((e) => [e, { portal: stored?.[e]?.portal ?? true, email: stored?.[e]?.email ?? false }])) as NotifyPrefs;
