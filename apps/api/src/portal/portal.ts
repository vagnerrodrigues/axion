import { BadRequestException, Body, ConflictException, Controller, Get, Headers, HttpException, Injectable, Module, Param, ParseUUIDPipe, Post, Query, Req, Res } from "@nestjs/common";
import { and, asc, desc, eq, inArray, notInArray, or, sql, type SQL } from "drizzle-orm";
import type { Request, Response } from "express";
import { z } from "zod";
import { catalogItems, clientContacts, clientOrgs, identities, kbArticles, serviceCategories, ticketAttachments, ticketMessages, ticketReads, tickets, ticketTypes, withContext, type Db, type Tx } from "@axion/db";
import { AuditService } from "../audit/audit.service.js";
import { AuthModule } from "../auth/auth.module.js";
import { mapDbError, notFound } from "../common/errors.js";
import { Ctx, Tenant, TenantGuard, type TenantCtx } from "../common/tenant.guard.js";
import { excerpt, fold, has, matches, searchWords } from "../common/search.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { InjectDb } from "../db/db.module.js";
import { readUpload, sendDownload, sendImage } from "../desk/attachment-http.js";
import { portalOptions, ticketCategoryPath } from "../desk/classification.js";
import { DeskModule } from "../desk/desk.module.js";
import { uploadNameSchema } from "../desk/tickets.schemas.js";
import { isLocked, TicketsService } from "../desk/tickets.service.js";
import { CatalogService, requestSchema } from "../itsm/catalog.js";
import { clientArticles, KbModule, KbService } from "../kb/kb.js";
import { ItsmModule } from "../itsm/itsm.module.js";

const uuid = new ParseUUIDPipe({ version: undefined });
import { onTicketStatus } from "../surveys/surveys.js";
/** Teto de arquivos por solicitante em 24 h: a conta do portal é de fora da organização. */
const DAY_BYTES = 200 * 1024 * 1024;

export const portalTicketSchema = z.object({
  subject: z.string().trim().min(3).max(300),
  description: z.string().trim().max(50_000).optional(),
  priority: z.enum(["high", "medium", "low"]).default("medium"),
});
export const portalListSchema = z.object({ q: z.string().trim().max(200).optional() });
/** Abertura pela tela: além do texto, o que o cliente escolheu nas listas (ADR-033). */
export const portalFormSchema = portalTicketSchema.extend({ typeId: z.uuid().optional(), categoryId: z.uuid().optional() });
export const portalMessageSchema = z.object({ body: z.string().trim().min(1).max(50_000) });
/** Pela tela, a mensagem também pode ser só o anexo (um print colado, por exemplo). */
export const portalReplySchema = z.object({
  body: z.string().trim().max(50_000).default(""),
  attachmentIds: z.array(z.uuid()).max(10).optional(),
}).refine((m) => m.body || m.attachmentIds?.length, { path: ["body"], message: "required" });
/** Reabrir pede o motivo: ele vira a primeira mensagem da conversa reaberta. */
export const portalReopenSchema = z.object({ reason: z.string().trim().min(3).max(50_000) });
/** Dias, a partir do fechamento, em que o próprio cliente reabre. Depois disso ele abre outro chamado (ADR-030). */
export const REOPEN_DAYS = 7;
const reopenUntil = (t: { status: string; closedAt: Date | null }) => {
  const until = t.status === "closed" && t.closedAt ? new Date(t.closedAt.getTime() + REOPEN_DAYS * 86_400_000) : null;
  return until && until > new Date() ? until : null;
};
export const portalRequestSchema = requestSchema.pick({ answers: true, details: true });
export type PortalTicket = z.infer<typeof portalFormSchema>;
export type PortalMessage = z.infer<typeof portalReplySchema>;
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

  /** Artigos liberados para este cliente. A busca ignora acento e procura no título e no texto. */
  articles(ctx: TenantCtx, q?: string) {
    return this.tx(ctx, async (tx) => {
      const c = await this.contact(tx, ctx);
      const rows = await tx.select({ id: kbArticles.id, title: kbArticles.title, body: kbArticles.body, category: serviceCategories.name, updatedAt: kbArticles.updatedAt })
        .from(kbArticles).leftJoin(serviceCategories, eq(serviceCategories.id, kbArticles.categoryId))
        .where(clientArticles(c?.clientOrgId ?? null)).orderBy(desc(kbArticles.updatedAt)).limit(500);
      const words = searchWords(q ?? "");
      return rows.filter((r) => { const text = fold(`${r.title} ${r.body}`); return words.every((w) => text.includes(w)); })
        .map(({ body, ...r }) => ({ ...r, excerpt: body.replace(/\s+/g, " ").trim().slice(0, 160) }));
    });
  }

  article(ctx: TenantCtx, id: string) {
    return this.tx(ctx, async (tx) => {
      const c = await this.contact(tx, ctx);
      const [a] = await tx.select({ id: kbArticles.id, title: kbArticles.title, body: kbArticles.body, updatedAt: kbArticles.updatedAt })
        .from(kbArticles).where(and(eq(kbArticles.id, id), clientArticles(c?.clientOrgId ?? null))).limit(1);
      if (!a) throw notFound("article");
      return a;
    });
  }

  /** Tipos e categorias para a abertura do chamado. */
  options(ctx: TenantCtx) { return this.tx(ctx, portalOptions); }

  list(ctx: TenantCtx, f: { number?: number; words?: string[]; onlyOpen?: boolean } = {}) {
    return this.tx(ctx, async (tx) => tx.select({
      id: tickets.id, number: tickets.number, subject: tickets.subject, status: tickets.status, priority: tickets.priority,
      type: tickets.type, createdAt: tickets.createdAt, updatedAt: tickets.updatedAt,
    }).from(tickets).where(and(
      await this.mine(tx, ctx),
      f.number ? eq(tickets.number, f.number) : undefined,
      f.onlyOpen ? notInArray(tickets.status, ["resolved", "closed", "cancelled"]) : undefined,
      f.words?.length ? this.found(f.words.join(" ")) : undefined,
    )).orderBy(desc(tickets.updatedAt)).limit(200));
  }

  /** Busca do solicitante: número, assunto, descrição e o que foi dito na conversa pública (nota interna nunca). */
  private found(q: string) {
    return matches(q, (w) => sql`exists (select 1 from ${ticketMessages}
      where ${ticketMessages.ticketId} = ${tickets.id} and ${ticketMessages.visibility} = 'public' and ${has(ticketMessages.body, w)})`);
  }

  /**
   * Tela inicial do portal: a última mensagem de cada chamado e se ela ainda não foi lida.
   * Com `q`, `match` traz o trecho que casou quando ele não está no assunto.
   */
  home(ctx: TenantCtx, q?: string) {
    return this.tx(ctx, async (tx) => {
      const rows = await tx.select({
        id: tickets.id, number: tickets.number, subject: tickets.subject, status: tickets.status, priority: tickets.priority,
        type: tickets.type, createdAt: tickets.createdAt, updatedAt: tickets.updatedAt, description: tickets.description, lastReadAt: ticketReads.lastReadAt,
      }).from(tickets)
        .leftJoin(ticketReads, and(eq(ticketReads.ticketId, tickets.id), eq(ticketReads.identityId, ctx.identityId)))
        .where(and(await this.mine(tx, ctx), q ? this.found(q) : undefined)).orderBy(desc(tickets.updatedAt)).limit(200);
      if (!rows.length) return [];
      const publicOf = and(inArray(ticketMessages.ticketId, rows.map((r) => r.id)), eq(ticketMessages.visibility, "public"));
      const latest = await tx.selectDistinctOn([ticketMessages.ticketId], {
        ticketId: ticketMessages.ticketId, body: ticketMessages.body, authorId: ticketMessages.authorId, authorType: ticketMessages.authorType,
        authorName: identities.name, createdAt: ticketMessages.createdAt,
      }).from(ticketMessages).leftJoin(identities, eq(identities.id, ticketMessages.authorId))
        .where(publicOf).orderBy(ticketMessages.ticketId, desc(ticketMessages.createdAt));
      const last = new Map(latest.map((m) => [m.ticketId, m]));
      const words = q ? searchWords(q) : [];
      const said = words.length ? await tx.select({ ticketId: ticketMessages.ticketId, body: ticketMessages.body }).from(ticketMessages)
        .where(and(publicOf, or(...words.map((w) => has(ticketMessages.body, w))))).orderBy(desc(ticketMessages.createdAt)).limit(500) : [];
      return rows.map(({ description, lastReadAt, ...r }) => {
        const m = last.get(r.id);
        const mine = m?.authorId === ctx.identityId;
        const missing = words.find((w) => !fold(r.subject).includes(w) && w !== String(r.number));
        const texts = missing ? [description ?? "", ...said.filter((x) => x.ticketId === r.id).map((x) => x.body)] : [];
        return {
          ...r, unread: !!m && !mine && (!lastReadAt || m.createdAt > lastReadAt),
          lastMessage: m ? { body: m.body.replace(/\s+/g, " ").trim().slice(0, 160), createdAt: m.createdAt, mine, author: !mine && m.authorType === "user" ? m.authorName : null, authorType: m.authorType } : null,
          match: missing ? texts.map((x) => excerpt(x, missing)).find(Boolean) ?? null : null,
        };
      });
    });
  }

  /** `markRead: false` quando quem lê é o assistente, não a pessoa. */
  get(ctx: TenantCtx, id: string, { markRead = true } = {}) {
    return this.tx(ctx, async (tx) => {
      const [t] = await tx.select({
        id: tickets.id, number: tickets.number, subject: tickets.subject, description: tickets.description, status: tickets.status,
        priority: tickets.priority, type: tickets.type, createdAt: tickets.createdAt, updatedAt: tickets.updatedAt, resolvedAt: tickets.resolvedAt, closedAt: tickets.closedAt,
        approvalStatus: tickets.approvalStatus, customFields: tickets.customFields, catalogItemId: tickets.catalogItemId,
        typeName: ticketTypes.name, categoryName: ticketCategoryPath,
        // Quem atende o chamado da própria pessoa: só o nome.
        assignee: identities.name,
      }).from(tickets).leftJoin(ticketTypes, eq(ticketTypes.id, tickets.typeId)).leftJoin(identities, eq(identities.id, tickets.assigneeId)).where(and(eq(tickets.id, id), await this.mine(tx, ctx))).limit(1);
      if (!t) throw notFound("ticket");
      // Marca a leitura da conversa: a equipe vê "Lida às" nas respostas públicas.
      if (markRead) await tx.insert(ticketReads).values({ tenantId: ctx.tenantId, ticketId: id, identityId: ctx.identityId })
        .onConflictDoUpdate({ target: [ticketReads.tenantId, ticketReads.ticketId, ticketReads.identityId], set: { lastReadAt: new Date() } });
      const messages = await tx.select({ id: ticketMessages.id, body: ticketMessages.body, authorId: ticketMessages.authorId, authorType: ticketMessages.authorType,
        authorName: identities.name, createdAt: ticketMessages.createdAt })
        .from(ticketMessages).leftJoin(identities, eq(identities.id, ticketMessages.authorId)).where(and(eq(ticketMessages.ticketId, id), eq(ticketMessages.visibility, "public"))).orderBy(asc(ticketMessages.createdAt));
      const files = await tx.select({ id: ticketAttachments.id, messageId: ticketAttachments.messageId, fileName: ticketAttachments.fileName,
        contentType: ticketAttachments.contentType, sizeBytes: ticketAttachments.sizeBytes })
        .from(ticketAttachments).innerJoin(ticketMessages, eq(ticketMessages.id, ticketAttachments.messageId))
        .where(and(eq(ticketAttachments.ticketId, id), eq(ticketMessages.visibility, "public"))).orderBy(asc(ticketAttachments.createdAt));
      const [item] = t.catalogItemId
        ? await tx.select({ name: catalogItems.name, fields: catalogItems.fields }).from(catalogItems).where(eq(catalogItems.id, t.catalogItemId)).limit(1)
        : [];
      const { catalogItemId: _, customFields, ...rest } = t;
      const answers = (customFields as { answers?: Record<string, unknown> } | null)?.answers ?? null;
      return {
        ...rest, reopenUntil: reopenUntil(t), catalog: item ? { name: item.name, fields: item.fields.map((f) => ({ key: f.key, label: f.label, type: f.type })), answers } : null,
        // Nome de quem respondeu (consultor) para o cliente ver com quem fala; IA e sistema sem nome de pessoa.
        messages: messages.map((m) => ({
          id: m.id, body: m.body, createdAt: m.createdAt, mine: m.authorId === ctx.identityId,
          author: m.authorId === ctx.identityId ? null : m.authorType === "user" ? m.authorName ?? null : null, authorType: m.authorType,
          attachments: files.filter((f) => f.messageId === m.id).map(({ messageId: _m, ...f }) => f),
        })),
      };
    });
  }

  create(ctx: TenantCtx, input: PortalTicket) {
    return this.tx(ctx, (tx) => this.createInTx(tx, ctx, input));
  }

  async createInTx(tx: Tx, ctx: TenantCtx, input: PortalTicket, type: "incident" | "service_request" | "question" = "incident") {
    const c = await this.contact(tx, ctx);
    if (input.typeId || input.categoryId) {
      const o = await portalOptions(tx);
      for (const [field, list] of [["typeId", o.types], ["categoryId", o.categories]] as const)
        if (input[field] && !list.some((x) => x.id === input[field])) throw new BadRequestException({ code: "invalid_reference", field });
    }
    const t = await this.tickets.createInTx(tx, ctx, {
      subject: input.subject, description: input.description, priority: input.priority, type, typeId: input.typeId, categoryId: input.categoryId, channel: "portal",
      contactId: c?.id, contractId: await this.tickets.soleContract(tx, c?.clientOrgId),
    }, { requesterIdentityId: ctx.identityId });
    return { id: t.id, number: t.number };
  }

  /** Resposta do cliente: sempre pública; não conta como primeira resposta da equipe. Aguardando cliente ou resolvido volta para aberto. */
  reply(ctx: TenantCtx, id: string, input: PortalMessage) {
    return this.tx(ctx, (tx) => this.replyInTx(tx, ctx, id, input));
  }

  /** Travado até o fim da transação: a equipe não fecha o chamado no meio do envio do cliente. */
  private async lockTicket(tx: Tx, ctx: TenantCtx, id: string) {
    const [t] = await tx.select().from(tickets).where(and(eq(tickets.id, id), await this.mine(tx, ctx))).limit(1).for("update");
    if (!t) throw notFound("ticket");
    return t;
  }

  /** O cliente reabre o que foi fechado, dentro do prazo. O motivo entra na conversa como mensagem dele. */
  reopen(ctx: TenantCtx, id: string, reason: string) {
    return this.tx(ctx, async (tx) => {
      const t = await this.lockTicket(tx, ctx, id);
      if (t.status === "cancelled") throw new ConflictException({ code: "ticket_cancelled" });
      if (t.status !== "closed") throw new ConflictException({ code: "not_closed" });
      if (!reopenUntil(t)) throw new ConflictException({ code: "reopen_expired" });
      await tx.update(tickets).set(await this.tickets.statusPatch(tx, t, "open")).where(eq(tickets.id, id));
      const [msg] = await tx.insert(ticketMessages).values({
        tenantId: ctx.tenantId, ticketId: id, visibility: "public", authorType: "user", authorId: ctx.identityId, body: reason,
      }).returning({ id: ticketMessages.id });
      await this.audit.record(tx, { tenantId: ctx.tenantId, actorType: "user", actorId: ctx.identityId, action: "ticket.reopened",
        targetType: "ticket", targetId: id, metadata: { messageId: msg!.id, via: "portal", changes: { status: { from: "closed", to: "open" } } }, ip: ctx.ip });
      return { id, status: "open" as const };
    });
  }

  private async openTicket(tx: Tx, ctx: TenantCtx, id: string) {
    const t = await this.lockTicket(tx, ctx, id);
    if (isLocked(t.status)) throw new ConflictException({ code: "ticket_closed" });
    return t;
  }

  /** Arquivo do cliente, enviado antes da mensagem que vai levá-lo (attachmentIds). */
  upload(ctx: TenantCtx, id: string, name: string, contentType: string, data: Buffer) {
    return this.tx(ctx, async (tx) => {
      await this.openTicket(tx, ctx, id);
      const [{ used }] = await tx.select({ used: sql<string>`coalesce(sum(${ticketAttachments.sizeBytes}), 0)` }).from(ticketAttachments)
        .where(and(eq(ticketAttachments.uploadedById, ctx.identityId), sql`${ticketAttachments.createdAt} > now() - interval '1 day'`)) as [{ used: string }];
      if (Number(used) + data.length > DAY_BYTES) throw new HttpException({ code: "daily_limit" }, 429);
      return this.tickets.uploadInTx(tx, ctx, id, name, contentType, data, { via: "portal" });
    });
  }

  /** Só arquivo de mensagem pública em chamado da própria pessoa: anexo de nota interna responde 404. */
  file(ctx: TenantCtx, id: string, attachmentId: string) {
    return this.tx(ctx, async (tx) => {
      const [a] = await tx.select({ fileName: ticketAttachments.fileName, storageKey: ticketAttachments.storageKey }).from(ticketAttachments)
        .innerJoin(tickets, eq(tickets.id, ticketAttachments.ticketId))
        .innerJoin(ticketMessages, eq(ticketMessages.id, ticketAttachments.messageId))
        .where(and(eq(ticketAttachments.id, attachmentId), eq(ticketAttachments.ticketId, id), eq(ticketMessages.visibility, "public"), await this.mine(tx, ctx))).limit(1);
      if (!a) throw notFound("attachment");
      return this.tickets.readFile(a);
    });
  }

  /**
   * Quem pediu avisa que o problema acabou: o chamado fica resolvido (não fechado) e a nota entra na conversa.
   * Uma mensagem depois disso reabre, e o fechamento segue a automação da organização.
   */
  async resolveInTx(tx: Tx, ctx: TenantCtx, id: string, note: string) {
    const t = await this.openTicket(tx, ctx, id);
    if (t.status === "resolved") throw new ConflictException({ code: "already_resolved" });
    if (t.approvalStatus === "pending") throw new ConflictException({ code: "approval_pending" });
    const [msg] = await tx.insert(ticketMessages).values({
      tenantId: ctx.tenantId, ticketId: id, visibility: "public", authorType: "user", authorId: ctx.identityId, body: note,
    }).returning({ id: ticketMessages.id });
    await tx.update(tickets).set(await this.tickets.statusPatch(tx, t, "resolved")).where(eq(tickets.id, id));
    await onTicketStatus(tx, ctx.tenantId, { ...t, status: "resolved" });
    await this.audit.record(tx, { tenantId: ctx.tenantId, actorType: "user", actorId: ctx.identityId, action: "ticket.resolved",
      targetType: "ticket", targetId: id, metadata: { messageId: msg!.id, via: "portal", changes: { status: { from: t.status, to: "resolved" } } }, ip: ctx.ip });
    return msg!;
  }

  async replyInTx(tx: Tx, ctx: TenantCtx, id: string, input: PortalMessage) {
    const t = await this.openTicket(tx, ctx, id);
    const [msg] = await tx.insert(ticketMessages).values({
      tenantId: ctx.tenantId, ticketId: id, visibility: "public", authorType: "user", authorId: ctx.identityId, body: input.body,
    }).returning({ id: ticketMessages.id, createdAt: ticketMessages.createdAt });
    const attached = await this.tickets.linkAttachments(tx, ctx, id, msg!.id, input.attachmentIds);
    const back = t.status === "pending_customer" || t.status === "resolved";
    if (back) await tx.update(tickets).set(await this.tickets.statusPatch(tx, t, "open")).where(eq(tickets.id, id));
    await this.audit.record(tx, { tenantId: ctx.tenantId, actorType: "user", actorId: ctx.identityId, action: "ticket.message_added",
      targetType: "ticket", targetId: id, metadata: { messageId: msg!.id, visibility: "public", via: "portal", attachments: attached || undefined, reopened: t.status === "resolved" || undefined,
        changes: back ? { status: { from: t.status, to: "open" } } : undefined }, ip: ctx.ip });
    return msg!;
  }

  /** Artigos liberados para clientes que podem resolver o problema. */
  async knowledge(ctx: TenantCtx, q: string) {
    const c = await this.tx(ctx, (tx) => this.contact(tx, ctx));
    return this.kb.answers(ctx, q, { orgId: c?.clientOrgId ?? null });
  }

  catalogItems(ctx: TenantCtx) {
    return this.tx(ctx, (tx) => tx.select({
      id: catalogItems.id, name: catalogItems.name, description: catalogItems.description, fields: catalogItems.fields, requiresApproval: catalogItems.requiresApproval,
    }).from(catalogItems).where(eq(catalogItems.status, "active")).orderBy(asc(catalogItems.sortOrder), asc(catalogItems.name)));
  }

  async request(ctx: TenantCtx, itemId: string, input: PortalRequest) {
    const c = await this.tx(ctx, (tx) => this.contact(tx, ctx));
    const t = await this.catalog.request(ctx, itemId, { ...input, contactId: c?.id, contractId: await this.tx(ctx, (tx) => this.tickets.soleContract(tx, c?.clientOrgId)) }, { requesterIdentityId: ctx.identityId });
    return { id: t.id, number: t.number };
  }
}

@Controller("portal")
@Tenant("requester")
export class PortalController {
  constructor(private readonly svc: PortalService) {}

  @Get("me") me(@Ctx() c: TenantCtx) { return this.svc.me(c); }
  @Get("knowledge") articles(@Ctx() c: TenantCtx, @Query(new ZodPipe(portalListSchema)) f: { q?: string }) { return this.svc.articles(c, f.q); }
  @Get("knowledge/:id") article(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.article(c, id); }
  @Get("ticket-options") options(@Ctx() c: TenantCtx) { return this.svc.options(c); }
  @Get("tickets") list(@Ctx() c: TenantCtx, @Query(new ZodPipe(portalListSchema)) f: { q?: string }) { return this.svc.home(c, f.q); }
  @Post("tickets") create(@Ctx() c: TenantCtx, @Body(new ZodPipe(portalFormSchema)) b: PortalTicket) { return this.svc.create(c, b); }
  @Get("tickets/:id") get(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.get(c, id); }
  @Post("tickets/:id/messages") reply(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(portalReplySchema)) b: PortalMessage) { return this.svc.reply(c, id, b); }
  @Post("tickets/:id/reopen") reopen(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(portalReopenSchema)) b: { reason: string }) { return this.svc.reopen(c, id, b.reason); }
  /** Corpo bruto (application/octet-stream), nome do arquivo em ?name=. */
  @Post("tickets/:id/attachments")
  upload(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Query(new ZodPipe(uploadNameSchema)) q: { name: string }, @Headers("x-file-type") fileType: string | undefined, @Req() req: Request) {
    const f = readUpload(req, fileType);
    return this.svc.upload(c, id, q.name, f.contentType, f.data);
  }
  @Get("tickets/:id/attachments/:attachmentId")
  async download(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Param("attachmentId", uuid) aid: string, @Res({ passthrough: true }) res: Response) { return sendDownload(res, await this.svc.file(c, id, aid)); }
  @Get("tickets/:id/attachments/:attachmentId/preview")
  async preview(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Param("attachmentId", uuid) aid: string, @Res({ passthrough: true }) res: Response) { return sendImage(res, await this.svc.file(c, id, aid)); }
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
