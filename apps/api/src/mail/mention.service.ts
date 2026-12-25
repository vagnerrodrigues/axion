import { Injectable } from "@nestjs/common";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { emailOutbox, identities, memberships, type Tx } from "@axion/db";
import { STAFF, type TenantCtx } from "../common/tenant.guard.js";
import { NotificationsService } from "../flow/notifications.js";
import { mailConfig } from "./mail.config.js";
import { findMentions } from "./mentions.js";

interface Source { ticketId: string; ticketNumber: number; subject: string; messageId: string; body: string; internal: boolean; chosen?: string[] }

/** Citações numa mensagem da equipe: aviso no app e e-mail na fila, na mesma transação da mensagem. */
@Injectable()
export class MentionService {
  constructor(private readonly notices: NotificationsService) {}

  async notify(tx: Tx, ctx: TenantCtx, src: Source) {
    const none = { names: [] as string[], email: !!mailConfig() };
    if (!src.body.includes("@")) return none;
    // Só gente ativa da equipe deste tenant pode ser citada: cliente nunca recebe nada daqui.
    const staff = await tx.select({ identityId: memberships.identityId, name: identities.name }).from(memberships)
      .innerJoin(identities, eq(identities.id, memberships.identityId))
      .where(and(eq(memberships.tenantId, ctx.tenantId), isNull(memberships.deactivatedAt), inArray(memberships.role, STAFF)));
    const ids = findMentions(src.body, staff, src.chosen).filter((id) => id !== ctx.identityId);
    if (!ids.length) return none;
    const config = mailConfig();
    const [author] = await tx.select({ name: identities.name }).from(identities).where(eq(identities.id, ctx.identityId));
    const actor = author?.name ?? "AXION";
    const excerpt = src.body.length > 300 ? `${src.body.slice(0, 300)}…` : src.body;
    await this.notices.send(tx, ctx.tenantId, { identityIds: ids }, {
      kind: "mention", title: `${actor}: ${src.subject}`, body: excerpt, link: `/tickets/${src.ticketId}`,
      data: { ticketNumber: src.ticketNumber, messageId: src.messageId, internal: src.internal },
    });
    // Sem SMTP configurado nada entra na fila: ligar o e-mail depois não dispara avisos antigos.
    if (config) await tx.insert(emailOutbox).values(ids.map((identityId) => ({
      tenantId: ctx.tenantId, identityId, kind: "mention",
      data: { actor, ticketId: src.ticketId, ticketNumber: src.ticketNumber, subject: src.subject, internal: src.internal, excerpt: config.excerpt ? excerpt : "" },
    })));
    return { names: staff.filter((s) => ids.includes(s.identityId)).map((s) => s.name), email: !!config };
  }
}
