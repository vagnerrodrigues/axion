import { Body, Controller, Get, HttpCode, Injectable, Logger, Post, Res, ServiceUnavailableException } from "@nestjs/common";
import { and, asc, desc, eq, inArray, isNotNull, notInArray, or } from "drizzle-orm";
import type { Response } from "express";
import { z } from "zod";
import { aiContext, aiTeachMessages, aiConversations, aiGuidance, aiMessages, aiRuns, clientContacts, clientOrgs, tenants, tickets, withContext, type Db, type Tx } from "@axion/db";
import { AuditService } from "../../audit/audit.service.js";
import { mapDbError, notFound } from "../../common/errors.js";
import { Ctx, MANAGERS, Tenant, type TenantCtx } from "../../common/tenant.guard.js";
import { ZodPipe } from "../../common/zod.pipe.js";
import { InjectDb } from "../../db/db.module.js";
import { AiGateway } from "../ai.gateway.js";
import { AiService } from "../ai.service.js";
import { trimHistory } from "../assistant/assistant.service.js";
import { groundTicket, isSocial, missingSource, NO_SEARCH, PRIORITY_MESSAGE, safeGround, withKnowledge } from "../assistant/grounding.js";
import { LOCALES, type AssistantEvent, type ChatRequest, type MessageMeta, type ProposalState, type Trace } from "../assistant/assistant.types.js";
import { PortalTools } from "../assistant/portal-tools.js";
import { contextBlock, environmentBlock, guidanceBlock, PORTAL_PROMPT_VERSION, PORTAL_SYSTEM } from "../assistant/prompt.js";
import { streamEvents } from "../assistant/sse.js";
import { settleTeach, TEACH_SYSTEM } from "../teach.prompt.js";
import { examplesBlock, relevantExamples } from "./examples.js";
import { agentBlock, applySkills, behaviorBlock, loadConfig, type Config } from "../behavior.js";

const HISTORY_MESSAGES = 30;
const TRACE_CHARS = 1_500;
/** Como o Contexto da IA aparece na lista do que foi aplicado. */
const ENVIRONMENT_LABEL = { "pt-BR": "Contexto da IA", en: "AI context", es: "Contexto de la IA" } as const;

export const trainingSendSchema = z.object({
  message: z.string().trim().min(1).max(4000),
  contactId: z.uuid(),
  conversationId: z.uuid().optional(),
  locale: z.enum(LOCALES).default("pt-BR"),
});
export type TrainingSend = z.infer<typeof trainingSendSchema>;

export const teachSendSchema = z.object({ message: z.string().trim().min(1).max(2000) });

interface Turn {
  conversationId: string; title: string; input: TrainingSend; history: ChatRequest["history"]; context: string;
  timezone: string;
  guidance: { title: string; content: string }[]; examples: Awaited<ReturnType<typeof relevantExamples>>; environment: string; config: Config; proposals: ProposalState[]; as: TenantCtx;
}

const cut = (s: string) => (s.length > TRACE_CHARS ? `${s.slice(0, TRACE_CHARS)}…` : s);

/**
 * Modo treinamento: o administrador conversa como um solicitante. Instruções, ferramentas e orientações são
 * as mesmas do portal, mas as propostas ficam só no registro da resposta: não existe o que aprovar, então
 * nenhum chamado muda.
 */
@Injectable()
export class TrainingChatService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly gateway: AiGateway,
    private readonly ai: AiService,
    private readonly portalTools: PortalTools,
  ) {}

  private tx<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>) {
    return withContext(this.db, { tenantId: ctx.tenantId, identityId: ctx.identityId }, fn).catch(mapDbError);
  }

  /** Solicitantes com acesso ao portal, com os chamados em aberto de cada um (para os exemplos). */
  requesters(ctx: TenantCtx) {
    return this.tx(ctx, async (tx) => {
      const people = await tx.select({ id: clientContacts.id, identityId: clientContacts.identityId, name: clientContacts.name, client: clientOrgs.name })
        .from(clientContacts).innerJoin(clientOrgs, eq(clientOrgs.id, clientContacts.clientOrgId))
        .where(and(eq(clientContacts.status, "active"), isNotNull(clientContacts.identityId))).orderBy(asc(clientContacts.name)).limit(200);
      if (!people.length) return [];
      const open = await tx.select({ number: tickets.number, contactId: tickets.contactId, requester: tickets.requesterIdentityId }).from(tickets)
        .where(and(notInArray(tickets.status, ["resolved", "closed", "cancelled"]),
          or(inArray(tickets.contactId, people.map((p) => p.id)), inArray(tickets.requesterIdentityId, people.map((p) => p.identityId!)))))
        .orderBy(desc(tickets.updatedAt)).limit(1000);
      return people.map(({ identityId, ...p }) => ({ ...p, openTickets: open.filter((t) => t.contactId === p.id || t.requester === identityId).map((t) => t.number).slice(0, 5) }));
    });
  }

  /** Chat de ensino da organização, do mais antigo para o mais novo. */
  teaching(ctx: TenantCtx) {
    return this.tx(ctx, async (tx) => (await tx.select({ id: aiTeachMessages.id, role: aiTeachMessages.role, content: aiTeachMessages.content, proposal: aiTeachMessages.proposal,
      status: aiTeachMessages.status, createdAt: aiTeachMessages.createdAt }).from(aiTeachMessages).orderBy(desc(aiTeachMessages.createdAt), desc(aiTeachMessages.id)).limit(60)).reverse());
  }

  async teach(ctx: TenantCtx, message: string) {
    await this.ai.assertAvailable();
    const system = await this.tx(ctx, async (tx) => {
      await this.ai.assertAllowed(tx, ctx);
      const [environment] = await tx.select().from(aiContext).limit(1);
      const guidance = await tx.select({ title: aiGuidance.title, content: aiGuidance.content }).from(aiGuidance).where(eq(aiGuidance.active, true)).orderBy(asc(aiGuidance.createdAt));
      return TEACH_SYSTEM + environmentBlock(environment, "staff") + guidanceBlock(guidance);
    });
    const r = await this.gateway.teach(system, message);
    return this.tx(ctx, async (tx) => {
      const [run] = await tx.insert(aiRuns).values({
        tenantId: ctx.tenantId, kind: "teach_chat", targetType: "tenant", targetId: ctx.tenantId, provider: r.provider, model: r.model, promptVersion: r.promptVersion,
        status: r.status, error: r.error, inputTokens: r.inputTokens, outputTokens: r.outputTokens, latencyMs: r.latencyMs, requestedBy: ctx.identityId,
      }).returning();
      await this.audit.record(tx, { tenantId: ctx.tenantId, actorType: "agent", actorId: null, action: "ai.teach_chat", targetType: "tenant", targetId: ctx.tenantId,
        metadata: { runId: run!.id, status: r.status, requestedBy: ctx.identityId }, ip: ctx.ip });
      if (!r.output) throw new ServiceUnavailableException({ code: "ai_unavailable" });
      const { reply, save, target, title, content } = settleTeach(message, r.output);
      const proposal = save && content.trim() ? { target, title: title.trim().slice(0, 120) || content.trim().slice(0, 60), content: content.trim().slice(0, 2000) } : null;
      await tx.insert(aiTeachMessages).values({ tenantId: ctx.tenantId, authorId: ctx.identityId, role: "user", content: message });
      await tx.insert(aiTeachMessages).values({ tenantId: ctx.tenantId, role: "assistant", content: reply, proposal, status: proposal ? "pending" : null });
    });
  }

  async prepare(ctx: TenantCtx, input: TrainingSend): Promise<Turn> {
    await this.ai.assertAvailable();
    return this.tx(ctx, async (tx) => {
      await this.ai.assertAllowed(tx, ctx);
      const [person] = await tx.select().from(clientContacts)
        .where(and(eq(clientContacts.id, input.contactId), eq(clientContacts.status, "active"), isNotNull(clientContacts.identityId))).limit(1);
      if (!person) throw notFound("contact");
      const [conv] = input.conversationId
        ? await tx.select().from(aiConversations).where(and(eq(aiConversations.id, input.conversationId), eq(aiConversations.trainingContactId, person.id))).limit(1)
        : await tx.insert(aiConversations).values({ tenantId: ctx.tenantId, identityId: ctx.identityId, title: input.message.split("\n")[0]!.slice(0, 80), trainingContactId: person.id }).returning();
      if (!conv) throw notFound("conversation");
      await tx.insert(aiMessages).values({ tenantId: ctx.tenantId, identityId: ctx.identityId, conversationId: conv.id, role: "user", content: input.message });
      const rows = (await tx.select().from(aiMessages).where(eq(aiMessages.conversationId, conv.id))
        .orderBy(desc(aiMessages.createdAt), desc(aiMessages.id)).limit(HISTORY_MESSAGES)).reverse();
      const usable = rows.filter((m) => m.content.trim() && ((m.meta as MessageMeta).status ?? "ok") === "ok");
      const proposals = rows.flatMap((m) => (m.meta as MessageMeta).trace?.proposals ?? []).slice(-10)
        .map((p) => ({ action: p.action, status: "pending", summary: summary(p.payload) }));
      const [org] = await tx.select({ name: tenants.name, timezone: tenants.timezone, assistantName: tenants.assistantName }).from(tenants).where(eq(tenants.id, ctx.tenantId)).limit(1);
      const guidance = await tx.select({ title: aiGuidance.title, content: aiGuidance.content }).from(aiGuidance)
        .where(and(eq(aiGuidance.active, true), inArray(aiGuidance.audience, ["all", "portal"]))).orderBy(asc(aiGuidance.createdAt), asc(aiGuidance.id));
      const [environment] = await tx.select().from(aiContext).limit(1);
      return {
        conversationId: conv.id, title: conv.title, input, timezone: org?.timezone ?? "America/Sao_Paulo", environment: environmentBlock(environment, "portal"), history: trimHistory(usable), proposals, guidance,
        examples: await relevantExamples(tx, input.message, "portal"), config: await loadConfig(tx),
        // As ferramentas leem como a pessoa simulada: ela vê aqui o mesmo que veria no portal.
        as: { tenantId: ctx.tenantId, identityId: person.identityId!, role: "requester", ip: ctx.ip },
        context: contextBlock({ now: new Date(), timezone: org?.timezone ?? "America/Sao_Paulo", organization: org?.name ?? "", assistant: org?.assistantName ?? null,
          person: person.name, role: "requester", locale: input.locale, page: "/portal", proposals }),
      };
    });
  }

  async run(ctx: TenantCtx, turn: Turn, emit: (e: AssistantEvent) => void, signal: AbortSignal) {
    emit({ type: "start", conversationId: turn.conversationId, title: turn.title });
    const box = applySkills(this.portalTools.toolbox(turn.as, turn.input.locale), turn.config, "requester");
    const calls: Trace["calls"] = [];
    const knowledge = box.specs.some((t) => t.name === "search_knowledge")
      ? await safeGround(turn.history, "portal", (q) => this.portalTools.knowledge(turn.as, q))
      : { block: "", articles: [] };
    if (knowledge.articles.length) {
      emit({ type: "tool", name: "search_knowledge" });
      calls.push({ name: "search_knowledge", input: { q: turn.input.message }, ok: true, output: cut(knowledge.block) });
    }
    const ticket = await groundTicket(turn.history, {
      ticket: (n) => this.portalTools.ticket(turn.as, n),
      openNumbers: () => this.portalTools.openNumbers(turn.as),
      propose: async (number) => box.specs.some((t) => t.name === "propose_reply") && !(await box.run("propose_reply", { number, body: PRIORITY_MESSAGE[turn.input.locale] })).isError,
    }, turn.timezone);
    if (ticket) calls.push({ name: "get_ticket", input: {}, ok: true, output: cut(ticket) });
    const r = await this.gateway.chat({
      system: PORTAL_SYSTEM + turn.environment + guidanceBlock(turn.guidance) + behaviorBlock(turn.config, "portal") + agentBlock(turn.config, "portal", turn.input.message) + examplesBlock(turn.examples), promptVersion: PORTAL_PROMPT_VERSION, context: withKnowledge(turn.context, knowledge) + (ticket ? `\n\n${ticket}` : ""), history: turn.history,
      locale: turn.input.locale, proposals: turn.proposals, tools: box.specs, signal,
      onText: (delta) => emit({ type: "text", delta }),
      run: async (name, input) => {
        if (name === "search_knowledge" && isSocial(turn.input.message)) return NO_SEARCH;
        emit({ type: "tool", name });
        const out = await box.run(name, input);
        calls.push({ name, input, ok: !out.isError, output: cut(out.content) });
        return out;
      },
    });
    const ok = r.status === "succeeded";
    const source = ok ? missingSource(r.output ?? "", knowledge.articles, turn.input.locale) : "";
    if (source) emit({ type: "text", delta: source });
    const used = [...new Set(calls.map((c) => c.name))];
    const meta: MessageMeta = {
      status: ok ? "ok" : r.status === "refused" ? "refused" : "failed", ...(r.error ? { error: r.error } : {}), tools: used,
      trace: { calls, proposals: box.proposals, guidance: [...(turn.environment ? [ENVIRONMENT_LABEL[turn.input.locale]] : []), ...turn.guidance.map((g) => g.title), ...turn.examples.map((e) => e.name)], model: r.model, latencyMs: r.latencyMs, inputTokens: r.inputTokens, outputTokens: r.outputTokens },
    };
    const message = await this.tx(ctx, async (tx) => {
      const [run] = await tx.insert(aiRuns).values({
        tenantId: ctx.tenantId, kind: "training_chat", targetType: "conversation", targetId: turn.conversationId,
        provider: r.provider, model: r.model, promptVersion: r.promptVersion, status: r.status, error: r.error,
        output: { tools: used }, inputTokens: r.inputTokens, outputTokens: r.outputTokens, latencyMs: r.latencyMs, requestedBy: ctx.identityId,
      }).returning();
      await this.audit.record(tx, {
        tenantId: ctx.tenantId, actorType: "agent", actorId: null, action: "ai.training_chat", targetType: "conversation", targetId: turn.conversationId,
        metadata: { runId: run!.id, status: r.status, tools: used, requestedBy: ctx.identityId, asContact: turn.input.contactId }, ip: ctx.ip,
      });
      const [msg] = await tx.insert(aiMessages).values({
        tenantId: ctx.tenantId, identityId: ctx.identityId, conversationId: turn.conversationId, role: "assistant", content: (r.output ?? "") + source, meta, runId: run!.id,
      }).returning();
      return { id: msg!.id, role: msg!.role, content: msg!.content, meta, createdAt: msg!.createdAt, proposals: [], feedback: null };
    });
    emit({ type: "done", message });
  }
}

function summary(payload: unknown) {
  const p = payload as { number?: number; ticket?: { subject?: string } };
  return p.number ? `#${p.number}` : p.ticket?.subject ?? "";
}

@Controller("ai/center/training")
@Tenant(...MANAGERS)
export class TrainingChatController {
  private readonly log = new Logger("TrainingChat");
  constructor(private readonly svc: TrainingChatService) {}

  @Get("requesters") requesters(@Ctx() c: TenantCtx) { return this.svc.requesters(c); }

  @Get("teach") teaching(@Ctx() c: TenantCtx) { return this.svc.teaching(c); }
  @Post("teach") @HttpCode(204)
  async teach(@Ctx() c: TenantCtx, @Body(new ZodPipe(teachSendSchema)) body: { message: string }) { await this.svc.teach(c, body.message); }

  @Post("messages")
  async send(@Ctx() c: TenantCtx, @Body(new ZodPipe(trainingSendSchema)) body: TrainingSend, @Res() res: Response) {
    const turn = await this.svc.prepare(c, body);
    await streamEvents(res, this.log, (emit, signal) => this.svc.run(c, turn, emit, signal));
  }
}
