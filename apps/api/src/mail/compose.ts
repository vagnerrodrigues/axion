import { and, eq } from "drizzle-orm";
import { notificationTemplates, type Tx } from "@axion/db";
import { DEFAULTS, frame, render, type MailEvent, type MailLocale } from "./mail.templates.js";

/** Texto em uso de um evento: o da organização, ou o padrão da plataforma. */
export async function templateFor(tx: Tx, tenantId: string, event: MailEvent, locale: MailLocale, allowCustom = true) {
  const fallback = DEFAULTS[locale][event];
  if (!allowCustom) return fallback;
  const [own] = await tx.select({ subject: notificationTemplates.subject, body: notificationTemplates.body }).from(notificationTemplates)
    .where(and(eq(notificationTemplates.tenantId, tenantId), eq(notificationTemplates.event, event), eq(notificationTemplates.locale, locale)));
  return own ? { ...own, action: fallback.action } : fallback;
}

/** Junta um ou vários avisos num e-mail. Com vários, o assunto é o do conjunto. */
export function compose(tpl: { subject: string; body: string; action: string }, items: Record<string, string>[], many?: string) {
  const parts = items.map((vars) => render(tpl, vars, tpl.action));
  return {
    subject: parts.length > 1 && many ? many : parts[0]!.subject,
    text: parts.map((p) => p.text).join("\n\n---\n\n"),
    html: frame(parts.map((p) => p.html)),
  };
}
