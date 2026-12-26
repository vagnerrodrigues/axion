import { Injectable } from "@nestjs/common";
import { sql, type SQL } from "drizzle-orm";
import { withContext, type Db, type Tx } from "@axion/db";
import { mapDbError } from "../../common/errors.js";
import type { TenantCtx } from "../../common/tenant.guard.js";
import { InjectDb } from "../../db/db.module.js";
import { AiGateway } from "../ai.gateway.js";
import { AiService } from "../ai.service.js";
import { tenantLimits } from "../../platform/modules.js";
import { AssistantTools } from "../assistant/tools.js";
import type { RunsFilter } from "./center.controller.js";
import { PortalTools } from "../assistant/portal-tools.js";
import { ARTICLE_SKILL, FLOW_SKILL, SKILL_ACTIONS, SKILLS, TRIAGE_SKILL } from "./skills.js";
import { loadConfig, skillEnabled } from "../behavior.js";

const PAGE = 30;
type Row = Record<string, unknown>;
const num = (v: unknown) => Number(v ?? 0);
/** Mudança que a IA aplicou sem esperar aprovação, como a triagem automática registra na auditoria. */
const AUTO = sql`e.actor_type = 'agent' AND e.action = 'ticket.updated' AND e.metadata->>'via' = 'ai_auto'`;
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());

/**
 * Leitura de ai_runs e ai_approvals para a gestão. Nunca devolve texto de conversa nem o conteúdo de
 * proposta feita no chat: a conversa é privada (ADR-011). Daqui saem só tipo, situação, consumo e autoria.
 */
@Injectable()
export class AiCenterService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly gateway: AiGateway,
    private readonly ai: AiService,
    private readonly tools: AssistantTools,
    private readonly portalTools: PortalTools,
  ) {}

  private tx<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>) {
    return withContext(this.db, { tenantId: ctx.tenantId, identityId: ctx.identityId }, fn).catch(mapDbError);
  }

  /** Demonstração e IA real nunca se misturam nos números: vale o modo em que o servidor está. */
  private get demo() { return this.gateway.provider === "mock"; }
  private scope(col: SQL) { return this.demo ? sql`${col} = 'mock'` : sql`${col} <> 'mock'`; }

  async overview(ctx: TenantCtx, days: number) {
    const available = await this.gateway.available();
    return this.tx(ctx, async (tx) => {
      const rows = async (q: SQL) => (await tx.execute(q)) as unknown as Row[];
      const one = async (q: SQL) => (await rows(q))[0] ?? {};
      const usage = await this.ai.dailyUsage(tx, ctx);
      const [t] = await rows(sql`SELECT timezone FROM tenants WHERE id = ${ctx.tenantId}`);
      const zone = String(t?.timezone ?? "America/Sao_Paulo");
      // Período em dias inteiros no fuso da organização, incluindo hoje.
      const since = sql`((((now() AT TIME ZONE ${zone})::date - ${days - 1}::int)::timestamp) AT TIME ZONE ${zone})`;
      // Treino e laboratório são de quem cuida da IA: não contam como atendimento.
      const inScope = sql`r.tenant_id = ${ctx.tenantId} AND r.created_at >= ${since} AND r.kind NOT IN ('training_chat', 'teach_chat', 'lab') AND ${this.scope(sql`r.provider`)}`;

      const totals = await one(sql`
        SELECT count(*) AS runs, count(*) FILTER (WHERE r.status = 'succeeded') AS succeeded,
          count(*) FILTER (WHERE r.status = 'failed') AS failed, count(*) FILTER (WHERE r.status = 'refused') AS refused,
          coalesce(sum(r.input_tokens), 0) AS input_tokens, coalesce(sum(r.output_tokens), 0) AS output_tokens,
          round(avg(r.latency_ms) FILTER (WHERE r.status = 'succeeded')) AS avg_latency_ms, count(DISTINCT r.requested_by) AS people
        FROM ai_runs r WHERE ${inScope}`);
      const decisions = await one(sql`
        SELECT count(*) FILTER (WHERE a.status = 'approved') AS approved, count(*) FILTER (WHERE a.status = 'rejected') AS rejected
        FROM ai_approvals a JOIN ai_runs r ON r.tenant_id = a.tenant_id AND r.id = a.run_id WHERE ${inScope}`);
      // Pendência é do momento, não do período. Proposta do chat só a dona da conversa decide, então fica fora.
      const pending = await one(sql`SELECT count(*) AS n FROM ai_approvals WHERE tenant_id = ${ctx.tenantId} AND status = 'pending' AND target_type <> 'conversation'`);
      const series = await rows(sql`
        SELECT to_char(d.day, 'YYYY-MM-DD') AS day, count(r.id) AS runs, count(r.id) FILTER (WHERE r.status <> 'succeeded') AS unsuccessful,
          coalesce(sum(r.input_tokens), 0) AS input_tokens, coalesce(sum(r.output_tokens), 0) AS output_tokens
        FROM generate_series((now() AT TIME ZONE ${zone})::date - ${days - 1}::int, (now() AT TIME ZONE ${zone})::date, interval '1 day') AS d(day)
        LEFT JOIN ai_runs r ON (r.created_at AT TIME ZONE ${zone})::date = d.day::date AND ${inScope}
        GROUP BY d.day ORDER BY d.day`);
      const errors = await rows(sql`
        SELECT r.error, count(*) AS n, max(r.created_at) AS last_at FROM ai_runs r
        WHERE ${inScope} AND r.status <> 'succeeded' GROUP BY r.error ORDER BY n DESC, last_at DESC LIMIT 5`);
      const models = await rows(sql`
        SELECT r.model, count(*) AS n, sum(r.input_tokens + r.output_tokens) AS tokens FROM ai_runs r
        WHERE ${inScope} GROUP BY r.model ORDER BY n DESC LIMIT 5`);

      // Avaliação é feita por pessoas; não passa pelo filtro de provedor porque a linha não guarda qual foi.
      const quality = await rows(sql`
        SELECT to_char(d.day, 'YYYY-MM-DD') AS day, count(f.id) FILTER (WHERE f.helped) AS helped, count(f.id) FILTER (WHERE NOT f.helped) AS not_helped
        FROM generate_series((now() AT TIME ZONE ${zone})::date - ${days - 1}::int, (now() AT TIME ZONE ${zone})::date, interval '1 day') AS d(day)
        LEFT JOIN ai_feedback f ON f.tenant_id = ${ctx.tenantId} AND (f.created_at AT TIME ZONE ${zone})::date = d.day::date
        GROUP BY d.day ORDER BY d.day`);
      const modules = await rows(sql`SELECT r.kind, count(*) AS n FROM ai_runs r WHERE ${inScope} GROUP BY r.kind ORDER BY n DESC`);
      // Conversa do portal que terminou em chamado confirmado = foi para a equipe.
      const portal = await one(sql`
        SELECT count(DISTINCT r.target_id) AS conversations,
          count(DISTINCT r.target_id) FILTER (WHERE EXISTS (SELECT 1 FROM ai_approvals a WHERE a.tenant_id = r.tenant_id AND a.target_type = 'conversation'
            AND a.target_id = r.target_id AND a.action = 'portal.create_ticket' AND a.status = 'approved')) AS ticketed
        FROM ai_runs r WHERE ${inScope} AND r.kind = 'portal_chat'`);
      const held = await one(sql`
        SELECT count(*) AS n FROM ai_runs r WHERE ${inScope} AND EXISTS (SELECT 1 FROM ai_approvals a WHERE a.tenant_id = r.tenant_id AND a.run_id = r.id)`);
      // Assunto = categoria dos chamados em que a IA trabalhou ou que nasceram de uma conversa com ela.
      const topics = await rows(sql`
        SELECT c.name, count(*) AS n FROM (
          SELECT r.target_id AS id FROM ai_runs r WHERE ${inScope} AND r.target_type = 'ticket'
          UNION
          SELECT k.id FROM ai_approvals a JOIN ai_runs r ON r.tenant_id = a.tenant_id AND r.id = a.run_id
            JOIN tickets k ON k.tenant_id = a.tenant_id AND k.number = (a.result->>'number')::int
            WHERE ${inScope} AND a.status = 'approved' AND a.action IN ('portal.create_ticket', 'assistant.create_ticket')
        ) x JOIN tickets t ON t.tenant_id = ${ctx.tenantId} AND t.id = x.id
        JOIN service_categories c ON c.tenant_id = t.tenant_id AND c.id = t.category_id
        GROUP BY c.name ORDER BY n DESC, c.name LIMIT 5`);
      const engine = await one(sql`
        SELECT max(r.created_at) FILTER (WHERE r.status = 'succeeded') AS last_ok,
          count(*) FILTER (WHERE r.status = 'failed' AND r.created_at >= now() - interval '24 hours' AND r.error ~ '^(local_|api_)') AS connection_errors,
          coalesce(sum(r.input_tokens + r.output_tokens) FILTER (WHERE r.created_at >= now() - interval '24 hours'), 0) AS tokens
        FROM ai_runs r WHERE r.tenant_id = ${ctx.tenantId} AND ${this.scope(sql`r.provider`)}`);

      return {
        status: { ...this.ai.status(), enabled: this.gateway.enabled && usage.moduleEnabled, moduleEnabled: usage.moduleEnabled, available },
        demo: this.demo, days,
        today: { used: usage.used, limit: usage.limit },
        totals: {
          runs: num(totals.runs), succeeded: num(totals.succeeded), failed: num(totals.failed), refused: num(totals.refused),
          inputTokens: num(totals.input_tokens), outputTokens: num(totals.output_tokens),
          avgLatencyMs: totals.avg_latency_ms == null ? null : num(totals.avg_latency_ms), people: num(totals.people),
        },
        decisions: { approved: num(decisions.approved), rejected: num(decisions.rejected), pending: num(pending.n) },
        series: series.map((s) => ({ day: String(s.day), runs: num(s.runs), unsuccessful: num(s.unsuccessful), inputTokens: num(s.input_tokens), outputTokens: num(s.output_tokens) })),
        quality: quality.map((q) => ({ day: String(q.day), helped: num(q.helped), notHelped: num(q.not_helped) })),
        modules: modules.map((m) => ({ kind: String(m.kind), count: num(m.n) })),
        portal: { conversations: num(portal.conversations), ticketed: num(portal.ticketed) },
        neededDecision: num(held.n),
        topics: topics.map((x) => ({ name: String(x.name), count: num(x.n) })),
        engine: { checkedAt: new Date().toISOString(), lastSuccessAt: iso(engine.last_ok), connectionErrors24h: num(engine.connection_errors), tokens24h: num(engine.tokens) },
        errors: errors.map((e) => ({ error: e.error as string | null, count: num(e.n), lastAt: iso(e.last_at) })),
        models: models.map((m) => ({ model: String(m.model), count: num(m.n), tokens: num(m.tokens) })),
      };
    });
  }

  /** Catálogo de habilidades com o uso no período. Restrição de papel sai da própria caixa de ferramentas. */
  async skills(ctx: TenantCtx, days: number) {
    const open = new Set(this.tools.toolbox({ ...ctx, role: "technician" }).specs.map((s) => s.name));
    const portal = new Set(this.portalTools.toolbox({ ...ctx, role: "requester" }).specs.map((s) => s.name));
    return this.tx(ctx, async (tx) => {
      const { modules } = await tenantLimits(tx, ctx.tenantId);
      const config = await loadConfig(tx);
      const on = (key: string) => this.gateway.enabled && modules.ai && (key !== FLOW_SKILL || modules.flow) && skillEnabled(config, key);
      const since = sql`now() - make_interval(days => ${days}::int)`;
      const base = sql`r.tenant_id = ${ctx.tenantId} AND r.created_at >= ${since} AND ${this.scope(sql`r.provider`)}`;
      const uses = (await tx.execute(sql`
        SELECT u.skill, count(*) AS n, max(r.created_at) AS last_at FROM ai_runs r
        CROSS JOIN LATERAL (
          SELECT ${TRIAGE_SKILL}::text AS skill WHERE r.kind = 'ticket_triage'
          UNION ALL
          SELECT ${ARTICLE_SKILL}::text WHERE r.kind = 'article_draft'
          UNION ALL
          SELECT ${FLOW_SKILL}::text WHERE r.kind = 'flow_proposal'
          UNION ALL
          SELECT jsonb_array_elements_text(r.output->'tools') WHERE r.kind IN ('assistant_chat', 'portal_chat') AND jsonb_typeof(r.output->'tools') = 'array'
        ) u WHERE ${base} GROUP BY u.skill`)) as unknown as Row[];
      const decided = (await tx.execute(sql`
        SELECT a.action, count(*) FILTER (WHERE a.status = 'approved') AS approved, count(*) FILTER (WHERE a.status = 'rejected') AS rejected
        FROM ai_approvals a JOIN ai_runs r ON r.tenant_id = a.tenant_id AND r.id = a.run_id WHERE ${base} GROUP BY a.action`)) as unknown as Row[];
      const [auto] = (await tx.execute(sql`
        SELECT count(*) AS n FROM audit_events e JOIN ai_runs r ON r.tenant_id = e.tenant_id AND r.id::text = e.metadata->>'runId'
        WHERE e.tenant_id = ${ctx.tenantId} AND e.created_at >= ${since} AND ${AUTO} AND ${base}`)) as unknown as Row[];
      // Lido pelo JSON da linha para valer também em banco sem a coluna (ela chega com a triagem automática).
      const [mode] = (await tx.execute(sql`SELECT to_jsonb(t)->>'ai_triage_mode' AS mode FROM tenants t WHERE t.id = ${ctx.tenantId}`)) as unknown as Row[];
      return {
        demo: this.demo, days,
        items: SKILLS.map((s) => {
          const u = uses.find((x) => x.skill === s.key);
          const d = decided.find((x) => x.action === SKILL_ACTIONS[s.key]);
          return {
            ...s, active: on(s.key), audiences: [...(s.source !== "assistant" || this.tools.toolbox({ ...ctx, role: "admin" }).specs.some((x) => x.name === s.key) ? ["staff" as const] : []), ...(portal.has(s.key) ? ["portal" as const] : [])], autonomy: s.key === TRIAGE_SKILL && mode?.mode === "auto_category" ? "acts" as const : s.autonomy,
            autoApplied: s.key === TRIAGE_SKILL ? num(auto?.n) : 0, managersOnly: s.source === "assistant" && !open.has(s.key), uses: num(u?.n), lastUsedAt: iso(u?.last_at),
            decisions: s.autonomy === "reads" || !SKILL_ACTIONS[s.key] ? null : { approved: num(d?.approved), rejected: num(d?.rejected) },
          };
        }),
      };
    });
  }

  async runs(ctx: TenantCtx, f: RunsFilter) {
    const w: SQL[] = [sql`r.tenant_id = ${ctx.tenantId}`];
    if (f.before) w.push(sql`r.id < ${f.before}::uuid`);
    // Mesma conta do indicador "esperando decisão": proposta do chat fica fora, porque só a dona da conversa decide.
    if (f.status === "pending")
      w.push(sql`EXISTS (SELECT 1 FROM ai_approvals p WHERE p.tenant_id = r.tenant_id AND p.run_id = r.id AND p.status = 'pending' AND p.target_type <> 'conversation')`);
    else if (f.status) w.push(sql`r.status = ${f.status}`);
    if (f.skill === TRIAGE_SKILL) w.push(sql`r.kind = 'ticket_triage'`);
    else if (f.skill === ARTICLE_SKILL) w.push(sql`r.kind = 'article_draft'`);
    else if (f.skill === FLOW_SKILL) w.push(sql`r.kind = 'flow_proposal'`);
    else if (f.skill) w.push(sql`r.kind IN ('assistant_chat', 'portal_chat') AND r.output->'tools' @> ${JSON.stringify([f.skill])}::jsonb`);
    return this.tx(ctx, async (tx) => {
      const rows = (await tx.execute(sql`
        SELECT r.id, r.kind, r.status, r.error, r.provider, r.model, r.prompt_version, r.input_tokens, r.output_tokens, r.latency_ms, r.created_at,
          i.name AS requested_by, t.id AS ticket_id, t.number AS ticket_number, t.subject AS ticket_subject,
          CASE WHEN r.kind IN ('assistant_chat', 'portal_chat') THEN r.output->'tools' END AS tools,
          CASE WHEN r.kind IN ('ticket_triage', 'flow_proposal') THEN r.output->'confidence' END AS confidence,
          (SELECT jsonb_agg(jsonb_build_object('action', a.action, 'status', a.status, 'decidedBy', di.name, 'decidedAt', a.decided_at) ORDER BY a.id)
             FROM ai_approvals a LEFT JOIN identities di ON di.id = a.decided_by
             WHERE a.tenant_id = r.tenant_id AND a.run_id = r.id) AS approvals,
          r.target_type = 'ticket' AND EXISTS (SELECT 1 FROM audit_events e WHERE e.tenant_id = r.tenant_id AND e.created_at >= r.created_at
             AND e.created_at < r.created_at + interval '1 hour' AND ${AUTO} AND e.metadata->>'runId' = r.id::text) AS auto_applied
        FROM ai_runs r
        LEFT JOIN identities i ON i.id = r.requested_by
        LEFT JOIN tickets t ON t.tenant_id = r.tenant_id AND r.target_type = 'ticket' AND t.id = r.target_id
        WHERE ${sql.join(w, sql` AND `)}
        ORDER BY r.id DESC LIMIT ${PAGE + 1}`)) as unknown as Row[];
      const items = rows.slice(0, PAGE).map((r) => ({
        id: String(r.id), kind: String(r.kind), status: r.status as "succeeded" | "failed" | "refused", error: r.error as string | null,
        demo: r.provider === "mock", model: String(r.model), promptVersion: String(r.prompt_version),
        inputTokens: num(r.input_tokens), outputTokens: num(r.output_tokens), latencyMs: num(r.latency_ms), createdAt: iso(r.created_at),
        requestedBy: r.requested_by as string | null,
        ticket: r.ticket_id ? { id: String(r.ticket_id), number: num(r.ticket_number), subject: String(r.ticket_subject) } : null,
        tools: Array.isArray(r.tools) ? r.tools as string[] : [], confidence: typeof r.confidence === "number" ? r.confidence : null,
        autoApplied: r.auto_applied === true, approvals: (r.approvals ?? []) as { action: string; status: string; decidedBy: string | null; decidedAt: string | null }[],
      }));
      return { items, next: rows.length > PAGE ? items.at(-1)!.id : null };
    });
  }
}
