import { Injectable } from "@nestjs/common";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { clientContacts, emailOutbox, identities, memberships, notifications, type Tx } from "@axion/db";
import { resolvePrefs, type NoticeEvent } from "../account/preferences.js";
import { mailConfig } from "./mail.config.js";
import { queueContactNotice } from "./queue.js";

interface About { id: string; number: number; subject: string; status: string; requesterIdentityId: string | null; contactId: string | null }

/**
 * Avisos para quem pediu o chamado, na mesma transação do que aconteceu, conforme as preferências dele.
 * Quem chama garante que o conteúdo é público: nota interna nunca passa por aqui.
 */
@Injectable()
export class RequesterNotices {
  opened(tx: Tx, tenantId: string, t: About, actorId: string | null) {
    return this.send(tx, tenantId, t, "opened", actorId, {});
  }

  status(tx: Tx, tenantId: string, t: About, actorId: string | null) {
    return this.send(tx, tenantId, t, "status", actorId, { status: t.status });
  }

  reply(tx: Tx, tenantId: string, t: About, body: string, messageId: string, actorId: string | null) {
    return this.send(tx, tenantId, t, "reply", actorId, { messageId, excerpt: body.length > 300 ? `${body.slice(0, 300)}…` : body });
  }

  private async send(tx: Tx, tenantId: string, t: About, event: NoticeEvent, actorId: string | null, extra: { status?: string; messageId?: string; excerpt?: string }) {
    const [contact] = t.contactId
      ? await tx.select({ identityId: clientContacts.identityId }).from(clientContacts).where(and(eq(clientContacts.tenantId, tenantId), eq(clientContacts.id, t.contactId)))
      : [];
    // Contato sem acesso ao portal recebe por e-mail; de status, só a conclusão.
    if (t.contactId && (event !== "status" || ["resolved", "closed"].includes(t.status)) && !(actorId && contact?.identityId === actorId)) {
      const body = extra.excerpt ?? "";
      await queueContactNotice(tx, tenantId, t.contactId, event, {
        ticketId: t.id, ticketNumber: t.number, subject: t.subject, status: extra.status, excerpt: mailConfig()?.excerpt ? body : "",
      });
    }
    const wanted = [...new Set([t.requesterIdentityId, contact?.identityId])].filter((x): x is string => !!x && x !== actorId);
    if (!wanted.length) return;
    // Só o solicitante ativo do portal: gente da equipe que abriu o chamado acompanha pela tela da equipe.
    const people = await tx.select({ id: memberships.identityId, prefs: identities.notifyPrefs }).from(memberships)
      .innerJoin(identities, eq(identities.id, memberships.identityId))
      .where(and(eq(memberships.tenantId, tenantId), eq(memberships.role, "requester"), isNull(memberships.deactivatedAt), inArray(memberships.identityId, wanted)));
    const config = mailConfig();
    const excerpt = extra.excerpt ?? "";
    const data = { ticketId: t.id, ticketNumber: t.number, subject: t.subject, status: extra.status, messageId: extra.messageId };
    for (const p of people) {
      const pref = resolvePrefs(p.prefs)[event];
      if (pref.portal) await tx.insert(notifications).values({
        tenantId, identityId: p.id, kind: `ticket.${event}`, title: t.subject.slice(0, 200), body: excerpt || null, link: `/portal/tickets/${t.id}`, data,
      });
      // Sem SMTP nada entra na fila: ligar o e-mail depois não dispara avisos antigos.
      if (pref.email && config) await tx.insert(emailOutbox).values({
        tenantId, identityId: p.id, kind: `portal.${event}`, data: { ...data, type: event, excerpt: config.excerpt ? excerpt : "" },
      });
    }
  }
}
