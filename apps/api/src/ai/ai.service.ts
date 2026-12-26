import { BadRequestException, ForbiddenException, ConflictException, HttpException, HttpStatus, Injectable, ServiceUnavailableException } from "@nestjs/common";
import { and, asc, desc, eq, gt, gte, like, lte, ne, or, sql } from "drizzle-orm";
import { aiApprovals, aiConversations, aiJobs, aiMessages, aiRuns, identities, clientOrgs, tenants, ticketMessages, tickets, withContext, type Db, type Tx } from "@axion/db";
import { AuditService } from "../audit/audit.service.js";
import { mapDbError, notFound } from "../common/errors.js";
import type { TenantCtx } from "../common/tenant.guard.js";
import { InjectDb } from "../db/db.module.js";
import { activeCategories, chain } from "../desk/classification.js";
import { TicketsService } from "../desk/tickets.service.js";
import { PortalService } from "../portal/portal.js";
import { tenantLimits } from "../platform/modules.js";
import { AiGateway } from "./ai.gateway.js";
import { classificationNote, type ClassificationDoubt, type NoteLocale } from "./classification-note.js";
import type { ProposalField } from "./flow-proposal.js";
import type { Triage } from "./triage.js";
import { createTicketPayload, portalCreatePayload, portalReplyPayload, portalResolvePayload, addNotePayload, updateTicketPayload } from "./assistant/assistant.types.js";
import { agentBlock, behaviorBlock, loadConfig, skillBlock, skillEnabled } from "./behavior.js";
import { FLOW_SKILL, TRIAGE_SKILL } from "./center/skills.js";

const MAX_MSG = 4000;
const INTAKE_TITLE = {
  "pt-BR": "Conversa com o assistente antes da abertura:", en: "Conversation with the assistant before the ticket was opened:", es: "Conversación con el asistente antes de la apertura:",
};
/** Mudança proposta pela triagem: só campos que a aprovação pode aplicar no chamado. */
interface TriagePayload {
  priority: string; type: string; categoryId: string | null;
  /** Como o chamado estava na análise. Campo que alguém mudou depois não é sobrescrito ao aprovar. */
  base?: { priority: string; type: string; categoryId: string | null };
}
/** Confiança mínima na categoria para gravar sem aprovação (decisão do produto, ADR-012). */
export const AUTO_CATEGORY_MIN = 0.85;
const CLOSED = ["resolved", "closed", "cancelled"];
const MAX_CATEGORIES = 500;
/** Proposta de uma etapa de IA de um fluxo (payload de ai_approvals). */
export const FLOW_ACTION = "flow.apply";
export interface FlowProposalPayload {
  reply: string | null;
  changes: { priority?: string; type?: string; categoryId?: string };
  base: { priority: string; type: string; categoryId: string | null };
  summary: string; rationale: string; confidence: number;
  flowId: string; flowName: string; instanceId: string;
}


@Injectable()
export class AiService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly gateway: AiGateway,
    private readonly tickets: TicketsService,
    private readonly portal: PortalService,
  ) {}

  private tx<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>) {
    return withContext(this.db, { tenantId: ctx.tenantId, identityId: ctx.identityId }, fn).catch(mapDbError);
  }

  status() {
    return { enabled: this.gateway.enabled, provider: this.gateway.provider, model: this.gateway.enabled ? this.gateway.model : null };
  }

  private tenantRow(ctx: TenantCtx) {
    return this.tx(ctx, async (tx) => [
      await tenantLimits(tx, ctx.tenantId),
      (await tx.select({ assistantName: tenants.assistantName, pronunciations: tenants.voicePronunciations }).from(tenants).where(eq(tenants.id, ctx.tenantId)).limit(1))[0],
    ] as const);
  }

  /** O que a voz precisa, sem perguntar ao modelo se está no ar: cada frase falada passa por aqui. */
  async voiceTenant(ctx: TenantCtx) {
    const [lim, org] = await this.tenantRow(ctx);
    return { moduleEnabled: lim.modules.ai, pronunciations: org?.pronunciations ?? [] };
  }

  /** Status visto pela organização: IA do servidor ligada E módulo ligado pelo operador. */
  async tenantStatus(ctx: TenantCtx) {
    const [lim, org] = await this.tenantRow(ctx);
    const base = this.status();
    return { ...base, assistantName: org?.assistantName ?? null, enabled: base.enabled && lim.modules.ai, moduleEnabled: lim.modules.ai, available: await this.gateway.available() };
  }

  /** Desligada e fora do ar são avisos diferentes: o segundo passa sozinho, e nada é gravado nem consumido. */
  async assertAvailable() {
    if (!this.gateway.enabled) throw new ServiceUnavailableException({ code: "ai_disabled" });
    if (!(await this.gateway.available())) throw new ServiceUnavailableException({ code: "ai_unavailable" });
  }

  /** Consumo das últimas 24 h contra o limite diário da organização. */
  async dailyUsage(tx: Tx, ctx: TenantCtx) {
    const lim = await tenantLimits(tx, ctx.tenantId);
    // Limite da organização (Console). Vazio cai no padrão do servidor e, sem ele, não há limite.
    const fallback = process.env.AI_DAILY_RUNS_PER_TENANT?.trim();
    const limit = lim.aiDailyRuns ?? (fallback ? Number(fallback) : null);
    const since = new Date(Date.now() - 24 * 3600_000);
    const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(aiRuns).where(gte(aiRuns.createdAt, since)) as [{ n: number }];
    return { moduleEnabled: lim.modules.ai, used: n, limit, portalLimit: lim.aiPortalDailyRuns };
  }

  /** Módulo ligado e limite diário da organização. Vale para toda execução de IA. */
  async assertAllowed(tx: Tx, ctx: TenantCtx) {
    const u = await this.dailyUsage(tx, ctx);
    if (!u.moduleEnabled) throw new ForbiddenException({ code: "module_disabled", module: "ai" });
    if (u.limit !== null && u.used >= u.limit) throw new HttpException({ code: "ai_quota" }, HttpStatus.TOO_MANY_REQUESTS);
    // No portal cada cliente tem o próprio teto, para um só não gastar a cota de toda a organização.
    if (ctx.role === "requester" && u.portalLimit !== null) {
      const since = new Date(Date.now() - 24 * 3600_000);
      const [mine] = await tx.select({ n: sql<number>`count(*)::int` }).from(aiRuns).where(and(eq(aiRuns.requestedBy, ctx.identityId), gte(aiRuns.createdAt, since)));
      if (mine!.n >= u.portalLimit) throw new HttpException({ code: "ai_person_quota" }, HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  /** Contexto do worker: organização sem pessoa. Só para o que a própria triagem automática faz. */
  private systemCtx(tenantId: string): TenantCtx { return { tenantId, identityId: "", role: "technician", ip: null }; }

  /** Triagem de um chamado recém-aberto. Devolve o motivo quando não há o que fazer. */
  async autoTriage(tenantId: string, ticketId: string): Promise<{ outcome: "done" | "skipped" | "retry"; reason?: string }> {
    const ctx = this.systemCtx(tenantId);
    const skip = await this.tx(ctx, async (tx) => {
      const [org] = await tx.select({ mode: tenants.aiTriageMode }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
      if (!org || org.mode === "off") return "mode_off";
      const [t] = await tx.select({ status: tickets.status }).from(tickets).where(eq(tickets.id, ticketId)).limit(1);
      if (!t || CLOSED.includes(t.status)) return "ticket_closed";
      if (!skillEnabled(await loadConfig(tx), TRIAGE_SKILL)) return "skill_disabled";
      const [done] = await tx.select({ id: aiRuns.id }).from(aiRuns)
        .where(and(eq(aiRuns.targetType, "ticket"), eq(aiRuns.targetId, ticketId), eq(aiRuns.kind, "ticket_triage"), eq(aiRuns.status, "succeeded"))).limit(1);
      return done ? "already_triaged" : null;
    });
    if (skip) return { outcome: "skipped", reason: skip };
    const { run } = await this.triageTicket(ctx, ticketId, true);
    if (run.status === "failed") return { outcome: "retry", reason: run.error ?? "failed" };
    return { outcome: "done", reason: run.status === "refused" ? "refused" : undefined };
  }

  /** Categorias que a IA pode escolher: o caminho inteiro, para ela ver a árvore e não trocar nomes repetidos. */
  private async categoryOptions(tx: Tx) {
    const active = await activeCategories(tx);
    return active.slice(0, MAX_CATEGORIES).map((c) => ({
      id: c.id, name: chain(active, c.id).reverse().map((n) => n.name).join(" > "), hasChildren: active.some((x) => x.parentId === c.id),
    }));
  }

  /**
   * Etapa de IA de um fluxo (ADR-014): propõe resposta e mudanças no chamado e sempre espera uma pessoa.
   * `link` roda na mesma transação da aprovação, para o fluxo ficar esperando exatamente por ela.
   */
  async proposeForFlow(tenantId: string, ticketId: string, step: { instruction: string; allow: ProposalField[]; flowId: string; flowName: string; instanceId: string; nodeId: string },
    link: (tx: Tx, r: { approvalId: string | null; runId: string; summary: string }) => Promise<void>) {
    await this.assertAvailable();
    const ctx = this.systemCtx(tenantId);
    const input = await this.tx(ctx, async (tx) => {
      await this.assertAllowed(tx, ctx);
      const [t] = await tx.select({ subject: tickets.subject, description: tickets.description, priority: tickets.priority, type: tickets.type, categoryId: tickets.categoryId, clientName: clientOrgs.name })
        .from(tickets).leftJoin(clientOrgs, eq(clientOrgs.id, tickets.clientOrgId)).where(eq(tickets.id, ticketId)).limit(1);
      if (!t) throw notFound("ticket");
      const msgs = await tx.select({ body: ticketMessages.body, authorType: ticketMessages.authorType }).from(ticketMessages)
        .where(and(eq(ticketMessages.ticketId, ticketId), eq(ticketMessages.visibility, "public"))).orderBy(desc(ticketMessages.createdAt)).limit(10);
      const cats = step.allow.includes("category") ? await this.categoryOptions(tx) : [];
      const config = await loadConfig(tx);
      if (!skillEnabled(config, FLOW_SKILL)) throw new ConflictException({ code: "skill_disabled" });
      return { extra: behaviorBlock(config, "staff") + skillBlock(config, FLOW_SKILL), cats, base: { priority: t.priority, type: t.type, categoryId: t.categoryId }, proposal: {
        instruction: step.instruction, allow: step.allow, subject: t.subject, description: t.description?.slice(0, MAX_MSG) ?? null, clientName: t.clientName,
        priority: t.priority, type: t.type, messages: msgs.reverse().map((m) => m.body.slice(0, MAX_MSG)), categories: cats.map((c) => c.name) } };
    });
    const r = await this.gateway.propose(input.proposal, input.extra);
    return this.tx(ctx, async (tx) => {
      const [run] = await tx.insert(aiRuns).values({
        tenantId, kind: "flow_proposal", targetType: "ticket", targetId: ticketId, provider: r.provider, model: r.model, promptVersion: r.promptVersion,
        status: r.status, output: r.output, error: r.error, inputTokens: r.inputTokens, outputTokens: r.outputTokens, latencyMs: r.latencyMs, requestedBy: null,
      }).returning({ id: aiRuns.id });
      await this.audit.record(tx, { tenantId, actorType: "agent", action: "ai.flow_proposal", targetType: "ticket", targetId: ticketId,
        metadata: { runId: run!.id, status: r.status, model: r.model, flowId: step.flowId, instanceId: step.instanceId, nodeId: step.nodeId } });
      if (r.status !== "succeeded" || !r.output) return { status: r.status, error: r.error };
      const o = r.output;
      const ok = (f: ProposalField) => step.allow.includes(f);
      const categoryId = ok("category") ? input.cats.find((c) => c.name === o.category)?.id ?? null : null;
      const changes: FlowProposalPayload["changes"] = {
        ...(ok("priority") && o.priority && o.priority !== input.base.priority ? { priority: o.priority } : {}),
        ...(ok("type") && o.type && o.type !== input.base.type ? { type: o.type } : {}),
        ...(categoryId && categoryId !== input.base.categoryId ? { categoryId } : {}),
      };
      const reply = ok("reply") ? o.reply?.trim() || null : null;
      let approvalId: string | null = null;
      if (reply || Object.keys(changes).length) {
        const payload: FlowProposalPayload = { reply, changes, base: input.base, summary: o.summary, rationale: o.rationale, confidence: o.confidence,
          flowId: step.flowId, flowName: step.flowName, instanceId: step.instanceId };
        const [ap] = await tx.insert(aiApprovals).values({ tenantId, runId: run!.id, action: FLOW_ACTION, targetType: "ticket", targetId: ticketId, payload }).returning({ id: aiApprovals.id });
        approvalId = ap!.id;
      }
      await link(tx, { approvalId, runId: run!.id, summary: o.summary });
      return { status: r.status, error: null };
    });
  }

  /** Aplica a proposta aprovada de um fluxo. A pessoa que aprova é a autora da resposta e da mudança. */
  private async applyFlowProposal(tx: Tx, ctx: TenantCtx, ap: typeof aiApprovals.$inferSelect, editedReply?: string) {
    const p = ap.payload as unknown as FlowProposalPayload;
    const meta = { via: "ai_approval", approvalId: ap.id, flowId: p.flowId, instanceId: p.instanceId };
    const [cur] = await tx.select({ version: tickets.version, priority: tickets.priority, type: tickets.type, categoryId: tickets.categoryId })
      .from(tickets).where(eq(tickets.id, ap.targetId)).limit(1).for("update");
    if (!cur) throw notFound("ticket");
    // Campo que alguém mudou depois da proposta fica como a pessoa deixou.
    const changes = Object.fromEntries(Object.entries(p.changes).filter(([k, v]) => cur[k as keyof typeof p.base] === p.base[k as keyof typeof p.base] && cur[k as keyof typeof p.base] !== v));
    if (Object.keys(changes).length) await this.tickets.updateInTx(tx, ctx, ap.targetId, { version: cur.version, ...changes } as never, meta);
    const body = p.reply ? editedReply?.trim() || p.reply : null;
    const msg = body ? await this.tickets.addMessageInTx(tx, ctx, ap.targetId, { body, visibility: "public" }, meta) : null;
    return { messageId: msg?.id ?? null, edited: !!body && body !== p.reply, changes: Object.keys(changes) };
  }

  /** Roda a triagem. auto = na abertura, sem pessoa pedindo. A chamada ao modelo fica fora da transação para não segurar conexão. */
  async triageTicket(ctx: TenantCtx, ticketId: string, auto = false) {
    await this.assertAvailable();
    const input = await this.tx(ctx, async (tx) => {
      await this.assertAllowed(tx, ctx);
      const [t] = await tx.select({ subject: tickets.subject, description: tickets.description, clientOrgId: tickets.clientOrgId,
        priority: tickets.priority, type: tickets.type, categoryId: tickets.categoryId })
        .from(tickets).where(eq(tickets.id, ticketId)).limit(1);
      if (!t) throw notFound("ticket");
      const msgs = await tx.select({ body: ticketMessages.body }).from(ticketMessages)
        .where(and(eq(ticketMessages.ticketId, ticketId), eq(ticketMessages.visibility, "public")))
        .orderBy(asc(ticketMessages.createdAt)).limit(5);
      // A conversa com o assistente fica no chamado como nota interna: é o melhor contexto para classificar.
      const [intake] = await tx.select({ body: ticketMessages.body }).from(ticketMessages)
        .where(and(eq(ticketMessages.ticketId, ticketId), eq(ticketMessages.visibility, "internal"), eq(ticketMessages.authorType, "agent"),
          or(...Object.values(INTAKE_TITLE).map((title) => like(ticketMessages.body, `${title}%`)))))
        .orderBy(asc(ticketMessages.createdAt)).limit(1);
      const cats = await this.categoryOptions(tx);
      const config = await loadConfig(tx);
      if (!skillEnabled(config, TRIAGE_SKILL)) throw new ConflictException({ code: "skill_disabled" });
      const [client] = t.clientOrgId
        ? await tx.select({ name: clientOrgs.name }).from(clientOrgs).where(eq(clientOrgs.id, t.clientOrgId)).limit(1)
        : [];
      return {
        extra: behaviorBlock(config, "triage") + skillBlock(config, TRIAGE_SKILL) + agentBlock(config, "triage", `${t.subject}\n${t.description ?? ""}`),
        cats, base: { priority: t.priority, type: t.type, categoryId: t.categoryId },
        triage: {
          subject: t.subject,
          description: t.description?.slice(0, MAX_MSG) ?? null,
          customerMessages: msgs.map((m) => m.body.slice(0, MAX_MSG)),
          intake: intake?.body.slice(-MAX_MSG * 2) ?? null,
          clientName: client?.name ?? null,
          categories: cats.map((c) => c.name),
        },
      };
    });

    const r = await this.gateway.triage(input.triage, input.extra);

    return this.tx(ctx, async (tx) => {
      const [run] = await tx.insert(aiRuns).values({
        tenantId: ctx.tenantId, kind: "ticket_triage", targetType: "ticket", targetId: ticketId,
        provider: r.provider, model: r.model, promptVersion: r.promptVersion, status: r.status,
        output: r.output, error: r.error, inputTokens: r.inputTokens, outputTokens: r.outputTokens,
        latencyMs: r.latencyMs, requestedBy: auto ? null : ctx.identityId,
      }).returning();
      await this.audit.record(tx, {
        tenantId: ctx.tenantId, actorType: "agent", actorId: null, action: "ai.ticket_triage", targetType: "ticket", targetId: ticketId,
        metadata: { runId: run!.id, status: r.status, model: r.model, ...(auto ? { auto: true } : { requestedBy: ctx.identityId }) }, ip: ctx.ip,
      });
      if (r.status !== "succeeded" || !r.output) {
        // Falha comum é tentada de novo pelo worker; recusa do modelo é definitiva.
        if (auto && r.status === "refused") await this.askToCheckCategory(tx, ctx, ticketId, { kind: "unavailable", quota: false }, run!.id);
        return { run: run!, approval: null };
      }

      // Trava o chamado: duas análises ao mesmo tempo (automática e pedida) não deixam duas sugestões pendentes.
      await tx.select({ id: tickets.id }).from(tickets).where(eq(tickets.id, ticketId)).for("update");
      // Sugestão nova substitui a pendente anterior do mesmo chamado.
      await tx.update(aiApprovals).set({ status: "expired", decidedAt: new Date() })
        .where(and(eq(aiApprovals.targetType, "ticket"), eq(aiApprovals.targetId, ticketId), eq(aiApprovals.action, "ticket.apply_triage"), eq(aiApprovals.status, "pending")));
      const chosen = input.cats.find((c) => c.name === r.output!.category);
      const catId = chosen?.id ?? null;
      const payload: TriagePayload = { priority: r.output.priority, type: r.output.type, categoryId: catId, base: input.base };
      if (auto) {
        const applied = catId ? await this.autoCategory(tx, ctx, ticketId, catId, run!, r.output) : false;
        if (applied) payload.categoryId = null; // já gravada: a aprovação trata só do resto
        const confidence = r.output.categoryConfidence;
        const doubt: ClassificationDoubt | null = !chosen ? { kind: "none" }
          : confidence < AUTO_CATEGORY_MIN ? { kind: "low", category: chosen.name, confidence }
          : applied && chosen.hasChildren ? { kind: "partial", category: chosen.name, confidence }
          : null; // confiança alta: já gravada, ou esperando aprovação no modo "suggest"
        if (doubt && input.cats.length) await this.askToCheckCategory(tx, ctx, ticketId, doubt, run!.id, r.output.language, applied ? chosen!.id : null);
        const [cur] = await tx.select({ priority: tickets.priority, type: tickets.type, categoryId: tickets.categoryId }).from(tickets).where(eq(tickets.id, ticketId)).limit(1);
        // Nada diferente do que o chamado já tem: não cria uma aprovação só para clicar.
        if (!cur || (payload.priority === cur.priority && payload.type === cur.type && (!payload.categoryId || payload.categoryId === cur.categoryId)))
          return { run: run!, approval: null };
      }
      const [approval] = await tx.insert(aiApprovals).values({
        tenantId: ctx.tenantId, runId: run!.id, action: "ticket.apply_triage", targetType: "ticket", targetId: ticketId, payload,
      }).returning();
      return { run: run!, approval: approval! };
    });
  }

  /**
   * Única mudança que a IA faz sem aprovação: a categoria de um chamado que ainda não tem uma, com confiança
   * alta e a organização no modo auto_category. Quem mudou, no histórico, é o agente.
   */
  private async autoCategory(tx: Tx, ctx: TenantCtx, ticketId: string, categoryId: string, run: typeof aiRuns.$inferSelect, out: Triage) {
    if (out.categoryConfidence < AUTO_CATEGORY_MIN) return false;
    const [org] = await tx.select({ mode: tenants.aiTriageMode }).from(tenants).where(eq(tenants.id, ctx.tenantId)).limit(1);
    if (org?.mode !== "auto_category") return false;
    const [cur] = await tx.select({ version: tickets.version, status: tickets.status, categoryId: tickets.categoryId })
      .from(tickets).where(eq(tickets.id, ticketId)).limit(1).for("update");
    if (!cur || cur.categoryId || CLOSED.includes(cur.status)) return false;
    await this.tickets.updateInTx(tx, ctx, ticketId, { version: cur.version, categoryId },
      { via: "ai_auto", runId: run.id, confidence: out.categoryConfidence }, "agent");
    await tx.update(tickets).set({
      aiTriage: { model: run.model, suggested: { categoryId, priority: out.priority, type: out.type }, confidence: out.categoryConfidence,
        applied: true, autoCategory: true, at: new Date().toISOString() },
    }).where(eq(tickets.id, ticketId));
    return true;
  }

  /**
   * Nota interna pedindo ao N1 para conferir a categoria. Não sai se alguém já classificou (ou trocou o que a IA
   * gravou), se o chamado fechou ou se a organização não tem categorias.
   */
  private async askToCheckCategory(tx: Tx, ctx: TenantCtx, ticketId: string, doubt: ClassificationDoubt, runId: string | null,
    locale?: NoteLocale, expected: string | null = null) {
    const [cur] = await tx.select({ status: tickets.status, categoryId: tickets.categoryId }).from(tickets).where(eq(tickets.id, ticketId)).limit(1).for("update");
    if (!cur || cur.categoryId !== expected || CLOSED.includes(cur.status)) return;
    if (!(await activeCategories(tx)).length) return;
    const [msg] = await tx.insert(ticketMessages).values({
      tenantId: ctx.tenantId, ticketId, visibility: "internal", authorType: "agent", body: classificationNote(doubt, locale),
    }).returning({ id: ticketMessages.id });
    await this.audit.record(tx, { tenantId: ctx.tenantId, actorType: "agent", actorId: null, action: "ticket.message_added", targetType: "ticket", targetId: ticketId,
      metadata: { messageId: msg!.id, visibility: "internal", via: "ai_classification", doubt: doubt.kind, runId }, ip: ctx.ip });
  }

  /** A triagem automática desistiu do chamado (limite diário ou falhas seguidas): avisa o N1. */
  async noteUnclassified(tenantId: string, ticketId: string, quota: boolean) {
    const ctx = this.systemCtx(tenantId);
    await this.tx(ctx, (tx) => this.askToCheckCategory(tx, ctx, ticketId, { kind: "unavailable", quota }, null));
  }

  forTicket(ctx: TenantCtx, ticketId: string) {
    return this.tx(ctx, async (tx) => {
      const runs = await tx.select().from(aiRuns)
        .where(and(eq(aiRuns.targetType, "ticket"), eq(aiRuns.targetId, ticketId), eq(aiRuns.kind, "ticket_triage"))).orderBy(desc(aiRuns.createdAt)).limit(5);
      const approvals = await tx.select().from(aiApprovals)
        .where(and(eq(aiApprovals.targetType, "ticket"), eq(aiApprovals.targetId, ticketId), eq(aiApprovals.action, "ticket.apply_triage"))).orderBy(desc(aiApprovals.createdAt)).limit(10);
      // Propostas das etapas de IA dos fluxos, à parte da triagem.
      const flowProposals = await tx.select().from(aiApprovals)
        .where(and(eq(aiApprovals.targetType, "ticket"), eq(aiApprovals.targetId, ticketId), eq(aiApprovals.action, FLOW_ACTION))).orderBy(desc(aiApprovals.createdAt)).limit(10);
      const lim = await tenantLimits(tx, ctx.tenantId);
      const [job] = await tx.select({ status: aiJobs.status, reason: aiJobs.reason }).from(aiJobs).where(eq(aiJobs.ticketId, ticketId)).limit(1);
      const [t] = await tx.select({ aiTriage: tickets.aiTriage, categoryId: tickets.categoryId }).from(tickets).where(eq(tickets.id, ticketId)).limit(1);
      // A categoria atual ainda é a que a IA gravou (se alguém trocou, deixa de ser).
      const autoCategory = !!t?.aiTriage?.autoCategory && t.categoryId === t.aiTriage.suggested.categoryId;
      return { job: job ?? null, autoCategory, ...this.status(), enabled: this.gateway.enabled && lim.modules.ai, moduleEnabled: lim.modules.ai, runs, approvals, flowProposals };
    });
  }

  /** Decisão humana. Aprovar aplica a mudança no chamado na mesma transação, com auditoria. */
  decide(ctx: TenantCtx, approvalId: string, approve: boolean, reason?: string, editedReply?: string) {
    return this.tx(ctx, async (tx) => {
      const [ap] = await tx.select().from(aiApprovals).where(eq(aiApprovals.id, approvalId)).limit(1).for("update");
      if (!ap) throw notFound("approval");
      // Solicitante decide só o que ele mesmo pediu no portal; proposta da equipe não existe para ele (e vice-versa).
      if (ap.action.startsWith("portal.") !== (ctx.role === "requester")) throw notFound("approval");
      // Proposta nascida numa conversa é de quem conversou: a RLS esconde a conversa dos demais.
      if (ap.targetType === "conversation") {
        const [c] = await tx.select({ id: aiConversations.id }).from(aiConversations).where(eq(aiConversations.id, ap.targetId)).limit(1);
        if (!c) throw notFound("approval");
      }
      if (ap.status !== "pending") throw new ConflictException({ code: "already_decided", status: ap.status });
      const now = new Date();
      let ticket: unknown = null;
      if (approve && ap.action === "ticket.apply_triage") {
        const p = ap.payload as TriagePayload;
        const [cur] = await tx.select({ version: tickets.version, priority: tickets.priority, type: tickets.type, categoryId: tickets.categoryId, aiTriage: tickets.aiTriage })
          .from(tickets).where(eq(tickets.id, ap.targetId)).limit(1).for("update");
        if (!cur) throw notFound("ticket");
        const [run] = await tx.select({ model: aiRuns.model, output: aiRuns.output }).from(aiRuns).where(eq(aiRuns.id, ap.runId)).limit(1);
        const changes: Record<string, unknown> = {};
        // Campo que alguém mudou depois da análise fica como a pessoa deixou.
        const untouched = (k: "priority" | "type" | "categoryId") => !p.base || p.base[k] === cur[k];
        if (p.priority !== cur.priority && untouched("priority")) changes.priority = p.priority;
        if (p.type !== cur.type && untouched("type")) changes.type = p.type;
        if (p.categoryId && p.categoryId !== cur.categoryId && untouched("categoryId")) changes.categoryId = p.categoryId;
        const confidence = (run?.output as { confidence?: number } | null)?.confidence ?? 0;
        // Tudo já estava assim (ou alguém mudou antes): registra a decisão sem tocar no chamado.
        if (Object.keys(changes).length) ticket = await this.tickets.updateInTx(tx, ctx, ap.targetId, { version: cur.version, ...changes } as never, { via: "ai_approval", approvalId });
        await tx.update(tickets).set({
          aiTriage: { model: run?.model ?? "", suggested: { priority: p.priority, type: p.type, categoryId: p.categoryId ?? (cur.aiTriage?.autoCategory ? cur.aiTriage.suggested.categoryId : undefined) },
            confidence, applied: true, autoCategory: !p.categoryId && cur.aiTriage?.autoCategory ? true : undefined, at: now.toISOString() },
        }).where(eq(tickets.id, ap.targetId));
      }
      const result = !approve ? null : ap.targetType === "conversation" ? await this.applyProposal(tx, ctx, ap)
        : ap.action === FLOW_ACTION ? await this.applyFlowProposal(tx, ctx, ap, editedReply) : null;
      const [row] = await tx.update(aiApprovals).set({
        result, status: approve ? "approved" : "rejected", decidedBy: ctx.identityId, decidedAt: now, reason: reason ?? null,
      }).where(eq(aiApprovals.id, approvalId)).returning();
      await this.audit.record(tx, {
        tenantId: ctx.tenantId, actorType: "user", actorId: ctx.identityId,
        action: approve ? "ai.approval.approved" : "ai.approval.rejected", targetType: ap.targetType, targetId: ap.targetId,
        metadata: { approvalId, action: ap.action, payload: ap.payload, reason }, ip: ctx.ip,
      });
      return { approval: row!, ticket };
    });
  }

  /** Aplica a proposta do assistente pelas mesmas regras da tela. A pessoa que confirma é a autora da mudança. */
  private async applyProposal(tx: Tx, ctx: TenantCtx, ap: typeof aiApprovals.$inferSelect) {
    if (ap.action === "assistant.create_ticket") {
      const { ticket } = createTicketPayload.parse(ap.payload);
      const t = await this.tickets.createInTx(tx, ctx, { ...ticket, channel: "chat" });
      return { ticketId: t.id, number: t.number };
    }
    if (ap.action === "assistant.update_ticket") {
      const p = updateTicketPayload.parse(ap.payload);
      const [cur] = await tx.select({ version: tickets.version, status: tickets.status, priority: tickets.priority, type: tickets.type, assigneeId: tickets.assigneeId })
        .from(tickets).where(eq(tickets.id, p.ticketId)).limit(1);
      if (!cur) throw notFound("ticket");
      const changes: Record<string, unknown> = {};
      for (const key of ["status", "priority", "type", "assigneeId"] as const) {
        const c = p.changes[key];
        if (!c) continue;
        // Alguém mexeu depois da proposta: a pessoa confirmou outra situação, então não aplica.
        if (cur[key] !== c.from) throw new ConflictException({ code: "proposal_stale", field: key });
        changes[key] = c.to;
      }
      // Pedido feito pelo assistente segue a regra da tela: sem responsável, só encaminhar.
      if (!changes.assigneeId) await this.tickets.requireOwner(tx, p.ticketId);
      await this.tickets.updateInTx(tx, ctx, p.ticketId, { version: cur.version, ...changes }, { via: "ai_approval", approvalId: ap.id });
      return { ticketId: p.ticketId, number: p.number };
    }
    if (ap.action === "portal.resolve") {
      const p = portalResolvePayload.parse(ap.payload);
      await this.portal.resolveInTx(tx, ctx, p.ticketId, p.note);
      return { ticketId: p.ticketId, number: p.number };
    }
    if (ap.action === "assistant.add_note") {
      const p = addNotePayload.parse(ap.payload);
      await this.tickets.requireOwner(tx, p.ticketId);
      await this.tickets.addMessageInTx(tx, ctx, p.ticketId, { body: p.note, visibility: "internal" }, { via: "ai_approval", approvalId: ap.id });
      return { ticketId: p.ticketId, number: p.number };
    }
    if (ap.action === "portal.create_ticket") {
      const { ticket: { type, ...ticket }, locale } = portalCreatePayload.parse(ap.payload);
      const t = await this.portal.createInTx(tx, ctx, ticket, type);
      await this.attachConversation(tx, ctx, ap, t.id, locale);
      return { ticketId: t.id, number: t.number };
    }
    if (ap.action === "portal.reply") {
      const p = portalReplyPayload.parse(ap.payload);
      await this.portal.replyInTx(tx, ctx, p.ticketId, p.message);
      return { ticketId: p.ticketId, number: p.number };
    }
    throw new BadRequestException({ code: "unknown_action" });
  }

  /**
   * Leva para o chamado, como nota interna, a conversa que o originou. O cartão avisa o cliente antes de confirmar.
   * Se a mesma conversa já abriu outro chamado, vai só o que veio depois dele.
   */
  private async attachConversation(tx: Tx, ctx: TenantCtx, ap: typeof aiApprovals.$inferSelect, ticketId: string, locale: keyof typeof INTAKE_TITLE) {
    const [run] = await tx.select({ createdAt: aiMessages.createdAt }).from(aiMessages).where(eq(aiMessages.runId, ap.runId)).limit(1);
    const [prev] = await tx.select({ at: aiMessages.createdAt }).from(aiApprovals).innerJoin(aiMessages, eq(aiMessages.runId, aiApprovals.runId))
      .where(and(eq(aiApprovals.targetId, ap.targetId), eq(aiApprovals.action, "portal.create_ticket"), eq(aiApprovals.status, "approved"), ne(aiApprovals.id, ap.id)))
      .orderBy(desc(aiMessages.createdAt)).limit(1);
    const rows = await tx.select({ role: aiMessages.role, content: aiMessages.content }).from(aiMessages).where(and(eq(aiMessages.conversationId, ap.targetId),
      run ? lte(aiMessages.createdAt, run.createdAt) : undefined, prev ? gt(aiMessages.createdAt, prev.at) : undefined)).orderBy(desc(aiMessages.createdAt)).limit(40);
    if (!rows.length) return;
    const [me] = await tx.select({ name: identities.name }).from(identities).where(eq(identities.id, ctx.identityId)).limit(1);
    const lines = rows.reverse().filter((m) => m.content.trim()).map((m) => `${m.role === "user" ? me?.name ?? "" : "AXION IA"}: ${m.content}`).join("\n\n");
    const body = `${INTAKE_TITLE[locale]}\n\n${lines.length > 20_000 ? `…${lines.slice(-20_000)}` : lines}`;
    const [msg] = await tx.insert(ticketMessages).values({ tenantId: ctx.tenantId, ticketId, visibility: "internal", authorType: "agent", body }).returning({ id: ticketMessages.id });
    await this.audit.record(tx, { tenantId: ctx.tenantId, actorType: "agent", actorId: null, action: "ticket.message_added", targetType: "ticket", targetId: ticketId,
      metadata: { messageId: msg!.id, visibility: "internal", via: "ai_intake", approvalId: ap.id }, ip: ctx.ip });
  }
}
