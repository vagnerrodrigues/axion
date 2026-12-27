import { knowledgeGaps } from "./gaps.js";
import { Injectable } from "@nestjs/common";
import { sql, type SQL } from "drizzle-orm";
import { withContext, type Db, type Tx } from "@axion/db";
import { mapDbError } from "../../common/errors.js";
import type { TenantCtx } from "../../common/tenant.guard.js";
import { InjectDb } from "../../db/db.module.js";
import { Embeddings } from "../../kb/embeddings.js";
import { mailConfig } from "../../mail/mail.config.js";
import { tenantLimits } from "../../platform/modules.js";
import { AiGateway } from "../ai.gateway.js";
import { ARTICLE_PROMPT_VERSION } from "../article.prompt.js";
import { ASSISTANT_PROMPT_VERSION, PORTAL_PROMPT_VERSION } from "../assistant/prompt.js";
import { FLOW_PROMPT_VERSION } from "../flow-proposal.js";
import { geminiVoiceOn } from "../gemini-voice.js";
import { TRIAGE_PROMPT_VERSION } from "../triage.js";

type Row = Record<string, unknown>;
const num = (v: unknown) => Number(v ?? 0);
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
/** Artigo publicado sem revisão há mais tempo que isto entra nas pendências. */
export const STALE_DAYS = 180;
/** Campos da organização que mudam o comportamento da IA. */
export const AI_TENANT_FIELDS = ["assistantName", "assistantAvatar", "aiTriageMode", "aiPortalDailyRuns", "voicePronunciations"];

export type ConnectionStatus = "up" | "down" | "configured" | "off";
export interface Connection {
  key: "model" | "database" | "embeddings" | "stt" | "tts" | "gemini" | "sefaz" | "email" | "api" | "webhooks";
  status: ConnectionStatus;
  /** Nada sai do servidor quando false. */
  external: boolean;
  detail: string | null;
  lastAt: string | null;
  errors: number;
}

/** Serviço HTTP do próprio servidor: qualquer resposta abaixo de 500 conta como no ar. */
async function reachable(base: string) {
  try {
    return (await fetch(`${base.replace(/\/+$/, "")}/health`, { signal: AbortSignal.timeout(2_000) })).status < 500;
  } catch {
    return false;
  }
}

/**
 * Áreas da Central que olham em volta da IA: o que ela sabe, com o que está ligada, o que precisa melhorar
 * e quem mudou o quê. Só leitura, sempre com dado gravado ou conferido na hora.
 */
@Injectable()
export class AiEcosystemService {
  constructor(@InjectDb() private readonly db: Db, private readonly gateway: AiGateway, private readonly embeddings: Embeddings) {}

  private tx<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>) {
    return withContext(this.db, { tenantId: ctx.tenantId, identityId: ctx.identityId }, fn).catch(mapDbError);
  }
  private rows = async (tx: Tx, q: SQL) => (await tx.execute(q)) as unknown as Row[];
  private one = async (tx: Tx, q: SQL) => (await this.rows(tx, q))[0] ?? {};

  private knowledgeCounts(tx: Tx, ctx: TenantCtx) {
    return this.one(tx, sql`
      SELECT count(*) FILTER (WHERE a.status = 'published') AS published,
        count(*) FILTER (WHERE a.status = 'draft') AS drafts,
        count(*) FILTER (WHERE a.status = 'archived') AS archived,
        count(*) FILTER (WHERE a.status = 'published' AND a.visibility = 'public') AS public,
        count(*) FILTER (WHERE a.status = 'published' AND i.status = 'indexed') AS indexed,
        count(*) FILTER (WHERE a.status = 'published' AND i.error IS NOT NULL) AS index_errors,
        count(*) FILTER (WHERE a.status = 'published' AND a.updated_at < now() - make_interval(days => ${STALE_DAYS}::int)) AS stale,
        max(a.updated_at) AS last_at
      FROM kb_articles a LEFT JOIN kb_index i ON i.tenant_id = a.tenant_id AND i.article_id = a.id
      WHERE a.tenant_id = ${ctx.tenantId}`);
  }

  knowledge(ctx: TenantCtx) {
    return this.tx(ctx, async (tx) => {
      const k = await this.knowledgeCounts(tx, ctx);
      return {
        semantic: this.embeddings.enabled, staleDays: STALE_DAYS, published: num(k.published), drafts: num(k.drafts), archived: num(k.archived),
        public: num(k.public), indexed: num(k.indexed), indexErrors: num(k.index_errors), stale: num(k.stale), lastUpdatedAt: iso(k.last_at),
      };
    });
  }

  async integrations(ctx: TenantCtx): Promise<{ checkedAt: string; items: Connection[] }> {
    const stt = process.env.AI_STT_URL, tts = process.env.AI_TTS_URL;
    const embeddingsUrl = this.embeddings.enabled ? process.env.EMBEDDINGS_URL! : null;
    // Serviços conferidos fora da transação: um que não responde não segura a conexão do banco.
    const [modelUp, embUp, sttUp, ttsUp] = await Promise.all([
      this.gateway.available(), embeddingsUrl ? reachable(embeddingsUrl) : false, stt ? reachable(stt) : false, tts ? reachable(tts) : false,
    ]);
    const data = await this.tx(ctx, async (tx) => ({
      model: await this.one(tx, sql`
        SELECT max(created_at) FILTER (WHERE status = 'succeeded') AS last_at,
          count(*) FILTER (WHERE status = 'failed' AND created_at >= now() - interval '24 hours' AND error ~ '^(local_|api_)') AS errors
        FROM ai_runs WHERE tenant_id = ${ctx.tenantId}`),
      index: await this.one(tx, sql`SELECT max(indexed_at) AS last_at, count(*) FILTER (WHERE error IS NOT NULL) AS errors FROM kb_index WHERE tenant_id = ${ctx.tenantId}`),
      sefaz: await this.one(tx, sql`
        SELECT max(polled_at) FILTER (WHERE ok) AS last_at, count(*) FILTER (WHERE NOT ok AND polled_at >= now() - interval '24 hours') AS errors,
          (SELECT ok FROM ops_sefaz_polls ORDER BY polled_at DESC LIMIT 1) AS ok FROM ops_sefaz_polls WHERE polled_at >= now() - interval '7 days'`),
      email: await this.one(tx, sql`SELECT max(sent_at) AS last_at, count(*) FILTER (WHERE status = 'failed') AS errors FROM email_outbox WHERE tenant_id = ${ctx.tenantId}`),
      api: await this.one(tx, sql`
        SELECT count(*) FILTER (WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())) AS n, max(last_used_at) AS last_at
        FROM api_tokens WHERE tenant_id = ${ctx.tenantId}`),
      hooks: await this.one(tx, sql`
        SELECT (SELECT count(*) FROM webhook_endpoints e WHERE e.tenant_id = ${ctx.tenantId} AND e.enabled) AS n,
          max(finished_at) FILTER (WHERE status = 'delivered') AS last_at,
          count(*) FILTER (WHERE status = 'failed' AND created_at >= now() - interval '24 hours') AS errors
        FROM webhook_deliveries WHERE tenant_id = ${ctx.tenantId}`),
    }));
    const local = (key: Connection["key"], configured: unknown, up: boolean, detail: string | null = null, lastAt: unknown = null, errors = 0): Connection =>
      ({ key, status: !configured ? "off" : up ? "up" : "down", external: false, detail, lastAt: iso(lastAt), errors });
    const sefazOn = process.env.SEFAZ_MONITOR !== "off";
    const items: Connection[] = [
      { ...local("model", this.gateway.enabled && this.gateway.provider !== "mock", modelUp, this.gateway.enabled ? this.gateway.model : null, data.model.last_at, num(data.model.errors)),
        external: this.gateway.provider === "anthropic" },
      local("database", true, true),
      local("embeddings", embeddingsUrl, embUp, this.embeddings.model, data.index.last_at, num(data.index.errors)),
      local("stt", stt, sttUp),
      local("tts", tts, ttsUp),
      // Voz externa: só dizemos que está configurada; conferir gastaria a cota.
      { key: "gemini", status: geminiVoiceOn() ? "configured" : "off", external: true, detail: null, lastAt: null, errors: 0 },
      { key: "sefaz", status: !sefazOn ? "off" : data.sefaz.ok === false ? "down" : data.sefaz.ok ? "up" : "configured", external: true, detail: null, lastAt: iso(data.sefaz.last_at), errors: num(data.sefaz.errors) },
      { key: "email", status: mailConfig() ? "configured" : "off", external: true, detail: null, lastAt: iso(data.email.last_at), errors: num(data.email.errors) },
      { key: "api", status: num(data.api.n) ? "configured" : "off", external: true, detail: String(num(data.api.n)), lastAt: iso(data.api.last_at), errors: 0 },
      { key: "webhooks", status: num(data.hooks.n) ? "configured" : "off", external: true, detail: String(num(data.hooks.n)), lastAt: iso(data.hooks.last_at), errors: num(data.hooks.errors) },
    ];
    return { checkedAt: new Date().toISOString(), items };
  }

  /** Pontos a melhorar, cada um com a contagem que o sustenta. Nada é alterado a partir daqui. */
  insights(ctx: TenantCtx) {
    return this.tx(ctx, async (tx) => {
      const k = await this.knowledgeCounts(tx, ctx);
      const fb = await this.one(tx, sql`
        SELECT count(*) AS n, min(created_at) AS first_at, max(created_at) AS last_at FROM ai_feedback
        WHERE tenant_id = ${ctx.tenantId} AND NOT helped AND reviewed_at IS NULL`);
      const failures = await this.rows(tx, sql`
        SELECT error, count(*) AS n, min(created_at) AS first_at, max(created_at) AS last_at FROM ai_runs
        WHERE tenant_id = ${ctx.tenantId} AND status = 'failed' AND error IS DISTINCT FROM 'aborted' AND created_at >= now() - interval '7 days'
        GROUP BY error ORDER BY n DESC LIMIT 3`);
      const waiting = await this.one(tx, sql`
        SELECT count(*) AS n, min(created_at) AS first_at, max(created_at) AS last_at FROM ai_approvals
        WHERE tenant_id = ${ctx.tenantId} AND status = 'pending' AND target_type <> 'conversation' AND created_at < now() - interval '24 hours'`);
      const jobs = await this.one(tx, sql`
        SELECT count(*) AS n, min(created_at) AS first_at, max(created_at) AS last_at FROM ai_jobs
        WHERE tenant_id = ${ctx.tenantId} AND status = 'failed' AND created_at >= now() - interval '30 days'`);

      type Insight = { key: string; impact: "high" | "medium" | "low"; area: "feedback" | "knowledge" | "activity"; count: number; detail: string | null; firstAt: string | null; lastAt: string | null };
      const items: Insight[] = [];
      const add = (key: string, impact: Insight["impact"], area: Insight["area"], r: Row, detail: string | null = null) => {
        if (num(r.n)) items.push({ key, impact, area, count: num(r.n), detail, firstAt: iso(r.first_at), lastAt: iso(r.last_at) });
      };
      for (const f of failures) add("failures", "high", "activity", f, f.error as string | null);
      add("negativeFeedback", "high", "feedback", fb);
      add("triageFailed", "medium", "activity", jobs);
      add("pendingDecisions", "medium", "activity", waiting);
      if (!num(k.published)) items.push({ key: "noKnowledge", impact: "high", area: "knowledge", count: num(k.drafts), detail: null, firstAt: null, lastAt: null });
      const gaps = await knowledgeGaps(tx, ctx.tenantId);
      add("knowledgeGaps", "medium", "knowledge", { n: gaps.uncovered, last_at: gaps.lastAt });
      add("indexErrors", "medium", "knowledge", { n: k.index_errors });
      add("staleKnowledge", "low", "knowledge", { n: k.stale });
      return { items };
    });
  }

  governance(ctx: TenantCtx) {
    return this.tx(ctx, async (tx) => {
      const lim = await tenantLimits(tx, ctx.tenantId);
      const org = await this.one(tx, sql`SELECT assistant_name, ai_triage_mode FROM tenants WHERE id = ${ctx.tenantId}`);
      const rules = await this.one(tx, sql`SELECT count(*) FILTER (WHERE active) AS active, count(*) AS total FROM ai_guidance WHERE tenant_id = ${ctx.tenantId}`);
      const history = await this.rows(tx, sql`
        SELECT e.id, e.action, e.actor_type, i.name AS actor, e.target_type, e.metadata, e.created_at FROM audit_events e
        LEFT JOIN identities i ON i.id = e.actor_id
        WHERE e.tenant_id = ${ctx.tenantId} AND (
          e.action LIKE 'ai.guidance\\_%' OR e.action LIKE 'ai.example\\_%' OR e.action LIKE 'ai.behavior\\_%' OR e.action LIKE 'ai.skill\\_%' OR e.action = 'ai.lab_published' OR e.action LIKE 'ai.recommendation\\_%' OR e.action LIKE 'ai.agent\\_%' OR e.action LIKE 'kb.document\\_%' OR e.action IN ('ai.feedback_reviewed', 'ai.context_saved', 'kb.article_created', 'kb.article_updated', 'platform.tenant_updated')
          OR (e.action = 'tenant.updated' AND jsonb_exists_any(e.metadata->'changes', ${sql.raw(`ARRAY['${AI_TENANT_FIELDS.join("','")}']`)})))
        ORDER BY e.id DESC LIMIT 50`);
      return {
        production: {
          provider: this.gateway.provider, model: this.gateway.enabled ? this.gateway.model : null, moduleEnabled: lim.modules.ai,
          prompts: { assistant: ASSISTANT_PROMPT_VERSION, portal: PORTAL_PROMPT_VERSION, triage: TRIAGE_PROMPT_VERSION, article: ARTICLE_PROMPT_VERSION, flow: FLOW_PROMPT_VERSION },
          assistantName: (org.assistant_name as string | null) ?? null, triageMode: String(org.ai_triage_mode),
          dailyRuns: lim.aiDailyRuns, portalDailyRuns: lim.aiPortalDailyRuns, rules: { active: num(rules.active), total: num(rules.total) },
        },
        history: history.map((h) => {
          const m = (h.metadata ?? {}) as { before?: Record<string, unknown>; after?: Record<string, unknown>; changes?: Record<string, unknown>; title?: string; name?: string };
          const tenant = h.action === "tenant.updated";
          // Da organização saem só os campos da IA; o resto do cadastro não é assunto desta tela.
          const pick = (o?: Record<string, unknown>) => (o && tenant ? Object.fromEntries(Object.entries(o).filter(([k]) => AI_TENANT_FIELDS.includes(k))) : o) ?? null;
          const version = h.target_type === "ai_guidance";
          const agent = h.target_type === "ai_agent";
          const config = h.target_type === "ai_behavior" || h.target_type === "ai_skill";
          return {
            id: num(h.id), action: String(h.action), actor: (h.actor as string | null) ?? null, createdAt: iso(h.created_at),
            subject: String(m.after?.title ?? m.before?.title ?? m.title ?? m.name ?? "") || null,
            before: version || tenant || config || agent ? pick(m.before) : null, after: version || config || agent ? m.after ?? null : tenant ? pick(m.changes) : null,
            restorable: version && !!m.before,
          };
        }),
      };
    });
  }
}
