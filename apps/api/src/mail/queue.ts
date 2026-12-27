import { and, eq, inArray, isNull } from "drizzle-orm";
import { clientContacts, clientOrgs, emailOutbox, memberships, notificationSettings, teamMembers, tenants, type Tx } from "@axion/db";
import { encryptionKey, open, seal } from "../auth/totp.js";
import { mailConfig } from "./mail.config.js";

/**
 * Entrada na fila de e-mail, sempre na transação de quem originou. Sem SMTP nada entra:
 * ligar o e-mail depois não dispara avisos antigos. O envio e o texto ficam no MailWorker.
 */

/** O segredo de um link fica cifrado na fila (quando há APP_ENCRYPTION_KEY) e sai dela depois do envio. */
export const hideToken = (token: string) => {
  const key = encryptionKey();
  return key ? seal(token, key) : token;
};
export const showToken = (stored: string) => {
  const key = encryptionKey();
  return key && stored.startsWith("v1.") ? open(stored, key) : stored;
};

export async function tenantLocale(tx: Tx, tenantId: string) {
  const [t] = await tx.select({ locale: tenants.defaultLocale }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
  return t?.locale ?? "pt-BR";
}

export async function queueInvitation(tx: Tx, i: { tenantId: string; invitationId: string; email: string; name?: string | null; locale?: string | null; role: string; token: string; expiresAt: Date }) {
  if (!mailConfig()) return false;
  await tx.insert(emailOutbox).values({
    tenantId: i.tenantId, toEmail: i.email, toName: i.name?.slice(0, 200) ?? null, toLocale: i.locale ?? (await tenantLocale(tx, i.tenantId)), kind: "invitation",
    data: { invitationId: i.invitationId, role: i.role, token: hideToken(i.token), expiresAt: i.expiresAt.toISOString() },
  });
  return true;
}

export async function queuePasswordReset(tx: Tx, r: { tenantId: string; identityId: string; token: string; expiresAt: Date }) {
  if (!mailConfig()) return false;
  await tx.insert(emailOutbox).values({
    tenantId: r.tenantId, identityId: r.identityId, kind: "password_reset", data: { token: hideToken(r.token), expiresAt: r.expiresAt.toISOString() },
  });
  return true;
}

interface NewTicket {
  id: string; number: number; subject: string; priority: string; description: string | null;
  assigneeId: string | null; teamId: string | null; clientOrgId: string | null;
}

/** Chamado novo: vai para o responsável; sem ele, para o time; sem time, para gestores e coordenadores. */
export async function queueNewTicket(tx: Tx, tenantId: string, t: NewTicket, actorId: string | null) {
  const config = mailConfig();
  if (!config) return;
  let ids: string[] = t.assigneeId ? [t.assigneeId] : [];
  if (!ids.length && t.teamId) {
    ids = (await tx.select({ id: teamMembers.identityId }).from(teamMembers).where(and(eq(teamMembers.tenantId, tenantId), eq(teamMembers.teamId, t.teamId)))).map((r) => r.id);
  }
  if (!ids.length) {
    ids = (await tx.select({ id: memberships.identityId }).from(memberships)
      .where(and(eq(memberships.tenantId, tenantId), inArray(memberships.role, ["admin", "manager", "coordinator"]), isNull(memberships.deactivatedAt))).limit(20)).map((r) => r.id);
  }
  ids = ids.filter((id) => id !== actorId);
  if (!ids.length) return;
  const [org] = t.clientOrgId ? await tx.select({ name: clientOrgs.name }).from(clientOrgs).where(eq(clientOrgs.id, t.clientOrgId)) : [];
  const text = t.description ?? "";
  await tx.insert(emailOutbox).values(ids.map((identityId) => ({
    tenantId, identityId, kind: "ticket_new",
    data: { ticketId: t.id, ticketNumber: t.number, subject: t.subject, priority: t.priority, client: org?.name ?? "",
      excerpt: config.excerpt ? (text.length > 300 ? `${text.slice(0, 300)}…` : text) : "" },
  })));
}

/** Contato sem acesso ao portal: recebe abertura, resposta e conclusão por e-mail, salvo se a organização desligar. */
export async function queueContactNotice(tx: Tx, tenantId: string, contactId: string, event: "opened" | "reply" | "status", data: Record<string, unknown>) {
  if (!mailConfig()) return;
  const [s] = await tx.select({ off: notificationSettings.disabledEvents }).from(notificationSettings).where(eq(notificationSettings.tenantId, tenantId));
  if (s?.off.includes("contact_email")) return;
  const [c] = await tx.select({ email: clientContacts.email, name: clientContacts.name, identityId: clientContacts.identityId, status: clientContacts.status, locale: clientContacts.locale })
    .from(clientContacts).where(and(eq(clientContacts.tenantId, tenantId), eq(clientContacts.id, contactId)));
  if (!c?.email || c.status !== "active") return;
  if (c.identityId) {
    // Tem vínculo (portal ou equipe): quem manda ali é a preferência da própria pessoa.
    const [m] = await tx.select({ id: memberships.identityId }).from(memberships)
      .where(and(eq(memberships.tenantId, tenantId), eq(memberships.identityId, c.identityId), isNull(memberships.deactivatedAt)));
    if (m) return;
  }
  await tx.insert(emailOutbox).values({
    tenantId, toEmail: c.email, toName: c.name.slice(0, 200), toLocale: c.locale ?? (await tenantLocale(tx, tenantId)), kind: `contact.${event}`, data: { ...data, contactId },
  });
}
