import { Body, ConflictException, Controller, Get, Injectable, Module, Param, ParseUUIDPipe, Post } from "@nestjs/common";
import { and, asc, desc, eq, ilike, notInArray, or, type SQL } from "drizzle-orm";
import { z } from "zod";
import { catalogItems, clientContacts, clientOrgs, identities, ticketMessages, ticketReads, tickets, withContext, type Db, type Tx } from "@axion/db";
import { AuditService } from "../audit/audit.service.js";
import { AuthModule } from "../auth/auth.module.js";
import { mapDbError, notFound } from "../common/errors.js";
import { Ctx, Tenant, TenantGuard, type TenantCtx } from "../common/tenant.guard.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { InjectDb } from "../db/db.module.js";
import { DeskModule } from "../desk/desk.module.js";
import { TicketsService } from "../desk/tickets.service.js";
import { CatalogService, requestSchema } from "../itsm/catalog.js";
import { KbModule, KbService } from "../kb/kb.js";
import { ItsmModule } from "../itsm/itsm.module.js";

const uuid = new ParseUUIDPipe({ version: undefined });

export const portalTicketSchema = z.object({
  subject: z.string().trim().min(3).max(300),
  description: z.string().trim().max(50_000).optional(),
  priority: z.enum(["high", "medium", "low"]).default("medium"),
});
export const portalMessageSchema = z.object({ body: z.string().trim().min(1).max(50_000) });
export const portalRequestSchema = requestSchema.pick({ answers: true, details: true });
export type PortalTicket = z.infer<typeof portalTicketSchema>;
export type PortalMessage = z.infer<typeof portalMessageSchema>;
type PortalRequest = z.infer<typeof portalRequestSchema>;

/**
 * Portal do cliente (papel requester). O solicitante só enxerga os próprios chamados
 * (abertos por ele ou em nome da pessoa ligada à conta) e só as mensagens públicas.
 * Nada de horas, custos, notas internas ou responsável interno. O assistente do portal lê por aqui também.
 */
@Injectable()
export class PortalService {
  constructor(@InjectDb() private readonly db: Db, private readonly audit: AuditService,
    private readonly tickets: TicketsService, private readonly catalog: CatalogService, private readonly kb: KbService) {}

  private tx<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>) {
    return withContext(this.db, { tenantId: ctx.tenantId, identityId: ctx.identityId }, fn).catch(mapDbError);
  }

  private async contact(tx: Tx, ctx: TenantCtx) {
    const [c] = await tx.select({ id: clientContacts.id, name: clientContacts.name, clientOrgId: clientContacts.clientOrgId, clientName: clientOrgs.name })
      .from(clientContacts).innerJoin(clientOrgs, eq(clientOrgs.id, clientContacts.clientOrgId))
      .where(and(eq(clientContacts.identityId, ctx.identityId), eq(clientContacts.status, "active"))).limit(1);
    return c ?? null;
  }

  private async mine(tx: Tx, ctx: TenantCtx): Promise<SQL> {
    const c = await this.contact(tx, ctx);
    const own = eq(tickets.requesterIdentityId, ctx.identityId);
    return c ? or(own, eq(tickets.contactId, c.id))! : own;
  }

  me(ctx: TenantCtx) {
    return this.tx(ctx, async (tx) => ({ contact: await this.contact(tx, ctx) }));
  }

  list(ctx: TenantCtx, f: { number?: number; words?: string[]; onlyOpen?: boolean } = {}) {
    return this.tx(ctx, async (tx) => tx.select({
      id: tickets.id, number: tickets.number, subject: tickets.subject, status: tickets.status, priority: tickets.priority,
      type: tickets.type, createdAt: tickets.createdAt, updatedAt: tickets.updatedAt,
    }).from(tickets).where(and(
      await this.mine(tx, ctx),
      f.number ? eq(tickets.number, f.number) : undefined,
      f.onlyOpen ? notInArray(tickets.status, ["resolved", "closed", "cancelled"]) : undefined,
      ...(f.words ?? []).map((w) => { const like = `%${w.replace(/[\\%_]/g, "\\$&")}%`; return or(ilike(tickets.subject, like), ilike(tickets.description, like)); }),
    )).orderBy(desc(tickets.updatedAt)).limit(200));
  }

  /** `markRead: false` quando quem lê é o assistente, não a pessoa. */
  get(ctx: TenantCtx, id: string, { markRead = true } = {}) {
    return this.tx(ctx, async (tx) => {
      const [t] = await tx.select({
        id: tickets.id, number: tickets.number, subject: tickets.subject, description: tickets.description, status: tickets.status,
        priority: tickets.priority, type: tickets.type, createdAt: tickets.createdAt, updatedAt: tickets.updatedAt, resolvedAt: tickets.resolvedAt,
        approvalStatus: tickets.approvalStatus, customFields: tickets.customFields, catalogItemId: tickets.catalogItemId,
      }).from(tickets).where(and(eq(tickets.id, id), await this.mine(tx, ctx))).limit(1);
      if (!t) throw notFound("ticket");
      // Marca a leitura da conversa: a equipe vê "Lida às" nas respostas públicas.
      if (markRead) await tx.insert(ticketReads).values({ tenantId: ctx.tenantId, ticketId: id, identityId: ctx.identityId })
        .onConflictDoUpdate({ target: [ticketReads.tenantId, ticketReads.ticketId, ticketReads.identityId], set: { lastReadAt: new Date() } });
      const messages = await tx.select({ id: ticketMessages.id, body: ticketMessages.body, authorId: ticketMessages.authorId, authorType: ticketMessages.authorType,
        authorName: identities.name, createdAt: ticketMessages.createdAt })
        .from(ticketMessages).leftJoin(identities, eq(identities.id, ticketMessages.authorId)).where(and(eq(ticketMessages.ticketId, id), eq(ticketMessages.visibility, "public"))).orderBy(asc(ticketMessages.createdAt));
      const [item] = t.catalogItemId
        ? await tx.select({ name: catalogItems.name, fields: catalogItems.fields }).from(catalogItems).where(eq(catalogItems.id, t.catalogItemId)).limit(1)
        : [];
      const { catalogItemId: _, customFields, ...rest } = t;
      const answers = (customFields as { answers?: Record<string, unknown> } | null)?.answers ?? null;
      return {
        ...rest, catalog: item ? { name: item.name, fields: item.fields.map((f) => ({ key: f.key, label: f.label, type: f.type })), answers } : null,
        // Nome de quem respondeu (consultor) para o cliente ver com quem fala; IA e sistema sem nome de pessoa.
        messages: messages.map((m) => ({
          id: m.id, body: m.body, createdAt: m.createdAt, mine: m.authorId === ctx.identityId,
          author: m.authorId === ctx.identityId ? null : m.authorType === "user" ? m.authorName ?? null : null, authorType: m.authorType,
        })),
      };
    });
  }

  create(ctx: TenantCtx, input: PortalTicket) {
    return this.tx(ctx, (tx) => this.createInTx(tx, ctx, input));
  }

  async createInTx(tx: Tx, ctx: TenantCtx, input: PortalTicket, type: "incident" | "service_request" | "question" = "incident") {
    const c = await this.contact(tx, ctx);
    const t = await this.tickets.createInTx(tx, ctx, {
      subject: input.subject, description: input.description, priority: input.priority, type, channel: "portal",
      contactId: c?.id,
    }, { requesterIdentityId: ctx.identityId });
    return { id: t.id, number: t.number };
  }

  /** Resposta do cliente: sempre pública; não conta como primeira resposta da equipe. Aguardando cliente ou resolvido volta para aberto. */
  reply(ctx: TenantCtx, id: string, input: PortalMessage) {
    return this.tx(ctx, (tx) => this.replyInTx(tx, ctx, id, input));
  }

  async replyInTx(tx: Tx, ctx: TenantCtx, id: string, input: PortalMessage) {
    const [t] = await tx.select({ id: tickets.id, status: tickets.status }).from(tickets).where(and(eq(tickets.id, id), await this.mine(tx, ctx))).limit(1);
    if (!t) throw notFound("ticket");
    if (t.status === "closed" || t.status === "cancelled") throw new ConflictException({ code: "ticket_closed" });
    const [msg] = await tx.insert(ticketMessages).values({
      tenantId: ctx.tenantId, ticketId: id, visibility: "public", authorType: "user", authorId: ctx.identityId, body: input.body,
    }).returning({ id: ticketMessages.id, createdAt: ticketMessages.createdAt });
    if (t.status === "pending_customer" || t.status === "resolved") {
      await tx.update(tickets).set({ status: "open", resolvedAt: null }).where(eq(tickets.id, id));
    }
    await this.audit.record(tx, { tenantId: ctx.tenantId, actorType: "user", actorId: ctx.identityId, action: "ticket.message_added",
      targetType: "ticket", targetId: id, metadata: { messageId: msg!.id, visibility: "public", via: "portal", reopened: t.status === "resolved" || undefined }, ip: ctx.ip });
    return msg!;
  }

  /** Artigos liberados para clientes que podem resolver o problema. */
  async knowledge(ctx: TenantCtx, q: string) {
    const c = await this.tx(ctx, (tx) => this.contact(tx, ctx));
    return this.kb.search(ctx, q, { orgId: c?.clientOrgId ?? null });
  }

  catalogItems(ctx: TenantCtx) {
    return this.tx(ctx, (tx) => tx.select({
      id: catalogItems.id, name: catalogItems.name, description: catalogItems.description, fields: catalogItems.fields, requiresApproval: catalogItems.requiresApproval,
    }).from(catalogItems).where(eq(catalogItems.status, "active")).orderBy(asc(catalogItems.sortOrder), asc(catalogItems.name)));
  }

  async request(ctx: TenantCtx, itemId: string, input: PortalRequest) {
    const c = await this.tx(ctx, (tx) => this.contact(tx, ctx));
    const t = await this.catalog.request(ctx, itemId, { ...input, contactId: c?.id }, { requesterIdentityId: ctx.identityId });
    return { id: t.id, number: t.number };
  }
}

@Controller("portal")
@Tenant("requester")
export class PortalController {
  constructor(private readonly svc: PortalService) {}

  @Get("me") me(@Ctx() c: TenantCtx) { return this.svc.me(c); }
  @Get("tickets") list(@Ctx() c: TenantCtx) { return this.svc.list(c); }
  @Post("tickets") create(@Ctx() c: TenantCtx, @Body(new ZodPipe(portalTicketSchema)) b: PortalTicket) { return this.svc.create(c, b); }
  @Get("tickets/:id") get(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.get(c, id); }
  @Post("tickets/:id/messages") reply(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(portalMessageSchema)) b: PortalMessage) { return this.svc.reply(c, id, b); }
  @Get("catalog") catalog(@Ctx() c: TenantCtx) { return this.svc.catalogItems(c); }
  @Post("catalog/:id/requests") request(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(portalRequestSchema)) b: PortalRequest) { return this.svc.request(c, id, b); }
}

@Module({
  imports: [AuthModule, DeskModule, ItsmModule, KbModule],
  controllers: [PortalController],
  providers: [PortalService, TenantGuard],
  exports: [PortalService],
})
export class PortalModule {}
