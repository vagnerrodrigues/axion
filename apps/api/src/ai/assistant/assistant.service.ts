import { Injectable, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { and, asc, desc, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import { aiApprovals, aiContext, aiConversations, aiFeedback, aiGuidance, aiMessages, aiRuns, identities, tenants, withContext, type Db, type Tx } from "@axion/db";
import { AuditService } from "../../audit/audit.service.js";
import { mapDbError, notFound } from "../../common/errors.js";
import type { TenantCtx } from "../../common/tenant.guard.js";
import { InjectDb } from "../../db/db.module.js";
import { AiGateway } from "../ai.gateway.js";
import { AiService } from "../ai.service.js";
import type { AssistantEvent, ChatRequest, FeedbackInput, ProposalState, MessageMeta, Ref, SendInput } from "./assistant.types.js";
import { ASSISTANT_PROMPT_VERSION, ASSISTANT_SYSTEM, contextBlock, environmentBlock, guidanceBlock, PORTAL_PROMPT_VERSION, PORTAL_SYSTEM } from "./prompt.js";
import { groundTicket, isSocial, missingSource, NO_SEARCH, PRIORITY_MESSAGE, safeGround, withKnowledge } from "./grounding.js";
import { nameGuard } from "./names.js";
import { PortalTools } from "./portal-tools.js";
import { AssistantTools } from "./tools.js";
import { examplesBlock, relevantExamples } from "../center/examples.js";
import { agentBlock, applySkills, behaviorBlock, loadConfig, type Config } from "../behavior.js";

const HISTORY_MESSAGES = 30;
const HISTORY_CHARS = 60_000;
const MAX_REFS = 15;
const WARM_MS = 30_000;

type Message = typeof aiMessages.$inferSelect;
type Approval = typeof aiApprovals.$inferSelect;
interface Turn { conversationId: string; title: string; input: SendInput; history: ChatRequest["history"]; context: string; guidance: string; proposals: ProposalState[]; config: Config; timezone: string; names: (string | null | undefined)[] }

/** Só vira link o registro citado na resposta: o código (#12) ou o nome, sem confundir #12 com #123. */
export function citedRefs(text: string, refs: Iterable<Ref>): Ref[] {
  return [...refs].filter((r) => {
    for (let i = text.indexOf(r.key); i >= 0; i = text.indexOf(r.key, i + 1))
      if (!/[\p{L}\p{N}]/u.test(text[i + r.key.length] ?? "") && !/[\p{L}\p{N}]/u.test(text[i - 1] ?? "")) return true;
    return false;
  }).slice(0, MAX_REFS);
}

/** Histórico que cabe no orçamento, do mais novo para trás, começando sempre por uma pergunta. */
export function trimHistory(rows: { role: "user" | "assistant"; content: string }[]) {
  const out: ChatRequest["history"] = [];
  let size = 0;
  for (const m of rows.toReversed()) {
    size += m.content.length;
    if (out.length && size > HISTORY_CHARS) break;
    out.unshift({ role: m.role, content: m.content });
  }
  while (out[0]?.role === "assistant") out.shift();
  return out;
}

@Injectable()
export class AssistantService implements OnApplicationBootstrap, OnApplicationShutdown {
  private warmTimer?: NodeJS.Timeout;
  private warm = false;
  private stopped = false;
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly gateway: AiGateway,
    private readonly ai: AiService,
    private readonly tools: AssistantTools,
    private readonly portalTools: PortalTools,
  ) {}

  /**
   * Modelo próprio lê as instruções uma vez e reaproveita. Lê antes da primeira pergunta (e de novo se ele reiniciar),
   * para a espera não cair em quem perguntar primeiro.
   */
  onApplicationBootstrap() {
    if (!this.gateway.needsWarmUp) return;
    // Uma leitura por vez: em CPU ela pode passar de um minuto, e o próximo giro só é marcado quando esta termina.
    const tick = async () => {
      if (!(await this.gateway.available())) this.warm = false;
      else if (!this.warm) this.warm = await this.warmUp();
      if (this.stopped) return;
      this.warmTimer = setTimeout(() => void tick(), WARM_MS);
      this.warmTimer.unref();
    };
    void tick();
  }
  onApplicationShutdown() { this.stopped = true; clearTimeout(this.warmTimer); }

  /** Só instruções e lista de ferramentas: nenhum dado de organização entra aqui. */
  private async warmUp() {
    const nobody = { tenantId: "", identityId: "", ip: null };
    return (await this.gateway.warmUp(PORTAL_SYSTEM, this.portalTools.toolbox({ ...nobody, role: "requester" }).specs))
      && this.gateway.warmUp(ASSISTANT_SYSTEM, this.tools.toolbox({ ...nobody, role: "admin" }).specs);
  }

  private tx<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>) {
    return withContext(this.db, { tenantId: ctx.tenantId, identityId: ctx.identityId }, fn).catch(mapDbError);
  }

  /** Quem era da equipe e virou solicitante não reabre conversa que consultou dado interno. */
  private visible(ctx: TenantCtx) {
    return ctx.role !== "requester" ? undefined
      : sql`NOT EXISTS (SELECT 1 FROM ai_messages m JOIN ai_runs r ON r.id = m.run_id WHERE m.conversation_id = ${aiConversations}.id AND r.kind <> 'portal_chat')`;
  }

  list(ctx: TenantCtx) {
    return this.tx(ctx, (tx) => tx.select({ id: aiConversations.id, title: aiConversations.title, updatedAt: aiConversations.updatedAt })
      .from(aiConversations).where(and(isNull(aiConversations.trainingContactId), this.visible(ctx))).orderBy(desc(aiConversations.updatedAt)).limit(50));
  }

  get(ctx: TenantCtx, id: string) {
    return this.tx(ctx, async (tx) => {
      const c = await this.conversation(tx, ctx, id);
      const rows = await tx.select().from(aiMessages).where(eq(aiMessages.conversationId, id)).orderBy(asc(aiMessages.createdAt), asc(aiMessages.id));
      const proposals = await this.proposals(tx, id);
      const rated = rows.length ? await tx.select({ messageId: aiFeedback.messageId, helped: aiFeedback.helped, correction: aiFeedback.correction }).from(aiFeedback)
        .where(and(eq(aiFeedback.identityId, ctx.identityId), inArray(aiFeedback.messageId, rows.map((m) => m.id)))) : [];
      return { id: c.id, title: c.title, messages: rows.map((m) => view(m, proposals, rated.find((f) => f.messageId === m.id))) };
    });
  }

  /** Copia a pergunta e a resposta avaliadas: a conversa segue privada, só o avaliado chega a quem cuida da IA. */
  feedback(ctx: TenantCtx, messageId: string, input: FeedbackInput) {
    return this.tx(ctx, async (tx) => {
      const [msg] = await tx.select().from(aiMessages).where(and(eq(aiMessages.id, messageId), eq(aiMessages.role, "assistant"))).limit(1);
      if (!msg) throw notFound("message");
      // Resposta do modo treinamento vale como resposta do portal: é o que ela simula.
      const conv = await this.conversation(tx, ctx, msg.conversationId, { training: true });
      const [asked] = await tx.select({ content: aiMessages.content }).from(aiMessages)
        .where(and(eq(aiMessages.conversationId, msg.conversationId), eq(aiMessages.role, "user"), lte(aiMessages.createdAt, msg.createdAt)))
        .orderBy(desc(aiMessages.createdAt), desc(aiMessages.id)).limit(1);
      const rating = { helped: input.helped, correction: (!input.helped && input.correction) || null };
      const [row] = await tx.insert(aiFeedback).values({
        tenantId: ctx.tenantId, identityId: ctx.identityId, messageId, audience: ctx.role === "requester" || conv.trainingContactId ? "portal" : "staff",
        question: asked?.content ?? "", answer: msg.content, ...rating,
      }).onConflictDoUpdate({ target: [aiFeedback.tenantId, aiFeedback.messageId], set: { ...rating, reviewedAt: null, updatedAt: new Date() } }).returning();
      await this.audit.record(tx, {
        tenantId: ctx.tenantId, actorType: "user", actorId: ctx.identityId, action: "ai.feedback", targetType: "ai_feedback", targetId: row!.id,
        metadata: { helped: rating.helped, corrected: !!rating.correction }, ip: ctx.ip,
      });
      return { id: row!.id, ...rating };
    });
  }

  remove(ctx: TenantCtx, id: string) {
    return this.tx(ctx, async (tx) => {
      await this.conversation(tx, ctx, id);
      await tx.update(aiApprovals).set({ status: "expired", decidedAt: new Date() })
        .where(and(eq(aiApprovals.targetType, "conversation"), eq(aiApprovals.targetId, id), eq(aiApprovals.status, "pending")));
      await tx.delete(aiConversations).where(eq(aiConversations.id, id));
      await this.audit.record(tx, { tenantId: ctx.tenantId, actorType: "user", actorId: ctx.identityId, action: "ai.conversation_deleted", targetType: "conversation", targetId: id, ip: ctx.ip });
    });
  }

  /** Conversa de treinamento fica na tela própria; aqui só entra quando quem chama pede. */
  private async conversation(tx: Tx, ctx: TenantCtx, id: string, { training = false } = {}) {
    const [c] = await tx.select().from(aiConversations)
      .where(and(eq(aiConversations.id, id), training ? undefined : isNull(aiConversations.trainingContactId), this.visible(ctx))).limit(1);
    if (!c) throw notFound("conversation");
    return c;
  }

  private proposals(tx: Tx, conversationId: string) {
    return tx.select().from(aiApprovals).where(and(eq(aiApprovals.targetType, "conversation"), eq(aiApprovals.targetId, conversationId))).orderBy(asc(aiApprovals.createdAt), asc(aiApprovals.id));
  }

  /** Confere permissão e limite, grava a pergunta e monta o contexto. Erro aqui ainda sai como HTTP normal. */
  async prepare(ctx: TenantCtx, input: SendInput): Promise<Turn> {
    await this.ai.assertAvailable();
    return this.tx(ctx, async (tx) => {
      await this.ai.assertAllowed(tx, ctx);
      const conv = input.conversationId
        ? await this.conversation(tx, ctx, input.conversationId)
        : (await tx.insert(aiConversations).values({ tenantId: ctx.tenantId, identityId: ctx.identityId, title: input.message.split("\n")[0]!.slice(0, 80) }).returning())[0]!;
      await tx.insert(aiMessages).values({ tenantId: ctx.tenantId, identityId: ctx.identityId, conversationId: conv.id, role: "user", content: input.message });
      await tx.update(aiConversations).set({ updatedAt: new Date() }).where(eq(aiConversations.id, conv.id));

      const rows = await tx.select().from(aiMessages).where(eq(aiMessages.conversationId, conv.id))
        .orderBy(desc(aiMessages.createdAt), desc(aiMessages.id)).limit(HISTORY_MESSAGES);
      const usable = rows.reverse().filter((m) => m.content.trim() && ((m.meta as MessageMeta).status ?? "ok") === "ok");
      const [org] = await tx.select({ name: tenants.name, timezone: tenants.timezone, assistantName: tenants.assistantName }).from(tenants).where(eq(tenants.id, ctx.tenantId)).limit(1);
      const [me] = await tx.select({ name: identities.name }).from(identities).where(eq(identities.id, ctx.identityId)).limit(1);
      const proposals = (await this.proposals(tx, conv.id)).slice(-10).map((p) => ({ action: p.action, status: p.status, summary: summary(p) }));
      const guidance = await tx.select({ title: aiGuidance.title, content: aiGuidance.content }).from(aiGuidance)
        .where(and(eq(aiGuidance.active, true), inArray(aiGuidance.audience, ["all", ctx.role === "requester" ? "portal" : "staff"])))
        .orderBy(asc(aiGuidance.createdAt), asc(aiGuidance.id));
      const [environment] = await tx.select().from(aiContext).limit(1);
      const config = await loadConfig(tx);
      return {
        config, timezone: org?.timezone ?? "America/Sao_Paulo",
        conversationId: conv.id, title: conv.title, input, history: trimHistory(usable), proposals, names: [me?.name, org?.assistantName], guidance: environmentBlock(environment, ctx.role === "requester" ? "portal" : "staff") + guidanceBlock(guidance)
          + behaviorBlock(config, ctx.role === "requester" ? "portal" : "staff")
          + agentBlock(config, ctx.role === "requester" ? "portal" : "staff", input.message)
          + examplesBlock(await relevantExamples(tx, input.message, ctx.role === "requester" ? "portal" : "staff")),
        context: contextBlock({ now: new Date(), timezone: org?.timezone ?? "America/Sao_Paulo", organization: org?.name ?? "", assistant: org?.assistantName ?? null, person: me?.name ?? "",
          role: ctx.role, locale: input.locale, page: input.page, proposals }),
      };
    });
  }

  /** Conversa com o modelo (fora de transação) e grava execução, auditoria, resposta e propostas juntas. */
  async run(ctx: TenantCtx, turn: Turn, emit: (e: AssistantEvent) => void, signal: AbortSignal) {
    emit({ type: "start", conversationId: turn.conversationId, title: turn.title });
    const portal = ctx.role === "requester";
    const box = applySkills(portal ? this.portalTools.toolbox(ctx, turn.input.locale) : this.tools.toolbox(ctx), turn.config, ctx.role);
    const used: string[] = [];
    // O que a pessoa escreveu e o que as ferramentas trouxeram: nomes dali não são "corrigidos"
    let seen = turn.history.filter((m) => m.role === "user").map((m) => m.content).join("\n");
    const guard = nameGuard(turn.names, () => seen);
    const say = (delta: string) => { if (delta) emit({ type: "text", delta }); };
    // A base é consultada antes do modelo, sem depender de ele lembrar de chamar a ferramenta (ADR-047).
    const tools = portal ? this.portalTools : this.tools;
    const knowledge = box.specs.some((t) => t.name === "search_knowledge")
      ? await safeGround(turn.history, portal ? "portal" : "staff", (q) => tools.knowledge(ctx, q))
      : { block: "", articles: [] };
    if (knowledge.articles.length) {
      used.push("search_knowledge");
      emit({ type: "tool", name: "search_knowledge" });
      seen += `\n${knowledge.block}`;
    }
    const ticket = portal ? await groundTicket(turn.history, {
      ticket: (n) => this.portalTools.ticket(ctx, n).then((t) => { if (t) box.refs.set(`ticket:${t.id}`, { kind: "ticket", id: t.id, key: `#${t.number}`, label: t.subject }); return t; }),
      openNumbers: () => this.portalTools.openNumbers(ctx),
      // Pela caixa de ferramentas: vale a mesma regra de habilidade desligada e de chamado encerrado.
      propose: async (number) => box.specs.some((t) => t.name === "propose_reply") && !(await box.run("propose_reply", { number, body: PRIORITY_MESSAGE[turn.input.locale] })).isError,
    }, turn.timezone) : "";
    if (ticket) {
      used.push("get_ticket");
      emit({ type: "tool", name: "get_ticket" });
      seen += `\n${ticket}`;
    }
    const r = await this.gateway.chat({
      system: (portal ? PORTAL_SYSTEM : ASSISTANT_SYSTEM) + turn.guidance, promptVersion: portal ? PORTAL_PROMPT_VERSION : ASSISTANT_PROMPT_VERSION, context: withKnowledge(turn.context, knowledge) + (ticket ? `\n\n${ticket}` : ""), history: turn.history, locale: turn.input.locale, proposals: turn.proposals, tools: box.specs, signal,
      onText: (delta) => say(guard.push(delta)),
      run: async (name, input) => {
        if (name === "search_knowledge" && isSocial(turn.input.message)) return NO_SEARCH;
        say(guard.end());
        if (!used.includes(name)) used.push(name);
        emit({ type: "tool", name });
        const result = await box.run(name, input);
        seen += `\n${JSON.stringify(result)}`;
        return result;
      },
    });
    say(guard.end());
    const ok = r.status === "succeeded";
    let text = guard.fix(r.output ?? "");
    const source = ok ? missingSource(text, knowledge.articles, turn.input.locale) : "";
    say(source);
    text += source;
    const meta: MessageMeta = { status: ok ? "ok" : r.status === "refused" ? "refused" : "failed", ...(r.error ? { error: r.error } : {}), tools: used, refs: citedRefs(text, box.refs.values()) };

    const message = await this.tx(ctx, async (tx) => {
      // O texto da conversa é privado: a execução e a auditoria guardam só o que foi consultado e proposto.
      const [run] = await tx.insert(aiRuns).values({
        tenantId: ctx.tenantId, kind: portal ? "portal_chat" : "assistant_chat", targetType: "conversation", targetId: turn.conversationId,
        provider: r.provider, model: r.model, promptVersion: r.promptVersion, status: r.status, error: r.error,
        output: { tools: used, proposals: ok ? box.proposals.map((p) => p.action) : [] },
        inputTokens: r.inputTokens, outputTokens: r.outputTokens, latencyMs: r.latencyMs, requestedBy: ctx.identityId,
      }).returning();
      await this.audit.record(tx, {
        tenantId: ctx.tenantId, actorType: "agent", actorId: null, action: "ai.assistant_chat", targetType: "conversation", targetId: turn.conversationId,
        metadata: { runId: run!.id, status: r.status, model: r.model, tools: used, requestedBy: ctx.identityId }, ip: ctx.ip,
      });
      // Conversa apagada enquanto a resposta era escrita: fica só o registro da execução.
      const [alive] = await tx.select({ id: aiConversations.id }).from(aiConversations).where(eq(aiConversations.id, turn.conversationId)).limit(1).for("update");
      if (!alive) return null;
      const [msg] = await tx.insert(aiMessages).values({
        tenantId: ctx.tenantId, identityId: ctx.identityId, conversationId: turn.conversationId, role: "assistant", content: text, meta, runId: run!.id,
      }).returning();
      await tx.update(aiConversations).set({ updatedAt: new Date() }).where(eq(aiConversations.id, turn.conversationId));
      const approvals = ok && box.proposals.length
        ? await tx.insert(aiApprovals).values(box.proposals.map((p) => ({
          tenantId: ctx.tenantId, runId: run!.id, action: p.action, targetType: "conversation", targetId: turn.conversationId, payload: p.payload,
        }))).returning()
        : [];
      return view(msg!, approvals);
    });
    if (message) emit({ type: "done", message });
    else emit({ type: "error", code: "not_found" });
  }
}

const view = (m: Message, proposals: Approval[], rating?: { helped: boolean; correction: string | null }) => ({
  id: m.id, role: m.role, content: m.content, meta: m.meta as MessageMeta, createdAt: m.createdAt,
  feedback: rating ? { helped: rating.helped, correction: rating.correction } : null,
  proposals: proposals.filter((p) => m.runId && p.runId === m.runId).map((p) => ({ id: p.id, action: p.action, payload: p.payload, status: p.status, result: p.result })),
});

function summary(p: Approval) {
  const done = p.result as { number?: number } | null;
  const payload = p.payload as { ticket?: { subject?: string }; number?: number };
  return done?.number ? `#${done.number}` : payload.number ? `#${payload.number}` : payload.ticket?.subject ?? "";
}
