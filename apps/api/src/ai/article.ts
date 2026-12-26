import { ConflictException, Controller, HttpCode, HttpException, HttpStatus, Injectable, Param, ParseUUIDPipe, Post } from "@nestjs/common";
import { asc, eq } from "drizzle-orm";
import { aiRuns, ticketMessages, tickets, withContext, type Db, type Tx } from "@axion/db";
import { AuditService } from "../audit/audit.service.js";
import { mapDbError, notFound } from "../common/errors.js";
import { Ctx, STAFF, Tenant, type TenantCtx } from "../common/tenant.guard.js";
import { InjectDb } from "../db/db.module.js";
import { KbService } from "../kb/kb.js";
import { AiGateway } from "./ai.gateway.js";
import { AiService } from "./ai.service.js";
import { behaviorBlock, loadConfig, skillBlock, skillEnabled } from "./behavior.js";
import { ARTICLE_SKILL } from "./center/skills.js";

/** Transforma chamado resolvido em rascunho de artigo. Só uma pessoa publica: é assim que solução de um cliente chega a outro. */
@Injectable()
export class ArticleDraftService {
  constructor(@InjectDb() private readonly db: Db, private readonly audit: AuditService, private readonly gateway: AiGateway,
    private readonly ai: AiService, private readonly kb: KbService) {}

  private tx<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>) {
    return withContext(this.db, { tenantId: ctx.tenantId, identityId: ctx.identityId }, fn).catch(mapDbError);
  }

  async fromTicket(ctx: TenantCtx, ticketId: string) {
    await this.ai.assertAvailable();
    const input = await this.tx(ctx, async (tx) => {
      await this.ai.assertAllowed(tx, ctx);
      const [t] = await tx.select({ subject: tickets.subject, description: tickets.description, status: tickets.status, categoryId: tickets.categoryId })
        .from(tickets).where(eq(tickets.id, ticketId)).limit(1);
      if (!t) throw notFound("ticket");
      if (t.status !== "resolved" && t.status !== "closed") throw new ConflictException({ code: "ticket_not_resolved" });
      const messages = await tx.select({ body: ticketMessages.body, authorType: ticketMessages.authorType, visibility: ticketMessages.visibility })
        .from(ticketMessages).where(eq(ticketMessages.ticketId, ticketId)).orderBy(asc(ticketMessages.createdAt));
      const config = await loadConfig(tx);
      if (!skillEnabled(config, ARTICLE_SKILL)) throw new ConflictException({ code: "skill_disabled" });
      return { ...t, messages: messages.slice(-40), extra: behaviorBlock(config, "staff") + skillBlock(config, ARTICLE_SKILL) };
    });
    const r = await this.gateway.draftArticle(input, input.extra);
    const saved = await this.tx(ctx, async (tx) => {
      const [run] = await tx.insert(aiRuns).values({
        tenantId: ctx.tenantId, kind: "article_draft", targetType: "ticket", targetId: ticketId, provider: r.provider, model: r.model, promptVersion: r.promptVersion,
        status: r.status, error: r.error, output: r.output && { title: r.output.title }, inputTokens: r.inputTokens, outputTokens: r.outputTokens, latencyMs: r.latencyMs, requestedBy: ctx.identityId,
      }).returning({ id: aiRuns.id });
      await this.audit.record(tx, { tenantId: ctx.tenantId, actorType: "agent", actorId: null, action: "ai.article_draft", targetType: "ticket", targetId: ticketId,
        metadata: { runId: run!.id, status: r.status, model: r.model, requestedBy: ctx.identityId }, ip: ctx.ip });
      return r.output && this.kb.createInTx(tx, ctx, { ...r.output, visibility: "internal", categoryId: input.categoryId }, { ticketId, runId: run!.id });
    });
    if (!saved) throw new HttpException({ code: "ai_failed" }, HttpStatus.BAD_GATEWAY);
    return saved;
  }
}

@Controller("tickets/:id/kb-draft")
@Tenant(...STAFF)
export class ArticleDraftController {
  constructor(private readonly svc: ArticleDraftService) {}
  @Post() @HttpCode(201) draft(@Ctx() c: TenantCtx, @Param("id", new ParseUUIDPipe({ version: undefined })) id: string) { return this.svc.fromTicket(c, id); }
}
