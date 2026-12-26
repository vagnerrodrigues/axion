/**
 * Acompanhamento da IA (ADR-045): avaliações com filtros, detalhe de uma execução e o que se decidiu
 * sobre cada recomendação. Tudo calculado dos registros; nada aqui muda o comportamento da IA.
 */
import { Injectable } from "@nestjs/common";
import { and, eq, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { aiRecommendations, withContext, type Db, type Tx } from "@axion/db";
import { AuditService } from "../../audit/audit.service.js";
import { mapDbError, notFound } from "../../common/errors.js";
import type { TenantCtx } from "../../common/tenant.guard.js";
import { InjectDb } from "../../db/db.module.js";
import { createTicketSchema } from "../../desk/tickets.schemas.js";
import { TicketsService } from "../../desk/tickets.service.js";
import { AiEcosystemService } from "./ecosystem.service.js";
import { knowledgeGaps } from "./gaps.js";
import { SKILL_KEYS } from "./skills.js";

export const evaluationsSchema = z.object({
  days: z.enum(["7", "30", "90"]).default("30").transform(Number),
  result: z.enum(["pending", "all", "helped", "notHelped"]).default("all"),
  module: z.enum(["staff", "portal"]).optional(),
  skill: z.enum(SKILL_KEYS).optional(),
  company: z.uuid().optional(),
  user: z.uuid().optional(),
  model: z.string().max(200).optional(),
});
export type EvaluationsFilter = z.infer<typeof evaluationsSchema>;

export const decisionSchema = z.object({
  key: z.string().min(1).max(200),
  action: z.enum(["approve", "reject", "postpone", "task", "forward", "reopen"]),
  days: z.number().int().min(1).max(90).default(7),
  /** Título e texto da tarefa, no idioma de quem a criou. */
  title: z.string().trim().min(1).max(300).optional(),
  description: z.string().trim().max(5000).optional(),
});
export type Decision = z.infer<typeof decisionSchema>;
const STATUS = { approve: "approved", reject: "rejected", postpone: "postponed", task: "task", forward: "forwarded" } as const;

type Row = Record<string, unknown>;
const num = (v: unknown) => Number(v ?? 0);
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

@Injectable()
export class MonitoringService {
  constructor(@InjectDb() private readonly db: Db, private readonly audit: AuditService, private readonly ecosystem: AiEcosystemService, private readonly ticketing: TicketsService) {}

  private tx<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>) {
    return withContext(this.db, { tenantId: ctx.tenantId, identityId: ctx.identityId }, fn).catch(mapDbError);
  }
  private async rows(tx: Tx, query: SQL) { return (await tx.execute(query)) as unknown as Row[]; }

  evaluations(ctx: TenantCtx, f: EvaluationsFilter) {
    // Uma linha por avaliação, com o modelo e as habilidades da resposta avaliada e a empresa de quem avaliou.
    const base = sql`
      SELECT f.id, f.audience, f.helped, f.correction, f.question, f.answer, f.reviewed_at, f.created_at, f.identity_id, i.name AS person,
        r.model, CASE WHEN jsonb_typeof(r.output->'tools') = 'array' THEN r.output->'tools' ELSE '[]'::jsonb END AS skills,
        o.id AS company_id, o.name AS company
      FROM ai_feedback f
      LEFT JOIN identities i ON i.id = f.identity_id
      LEFT JOIN ai_messages m ON m.tenant_id = f.tenant_id AND m.id = f.message_id
      LEFT JOIN ai_runs r ON r.tenant_id = m.tenant_id AND r.id = m.run_id
      LEFT JOIN client_contacts c ON c.tenant_id = f.tenant_id AND c.identity_id = f.identity_id
      LEFT JOIN client_orgs o ON o.tenant_id = c.tenant_id AND o.id = c.client_org_id
      WHERE f.tenant_id = ${ctx.tenantId}`;
    const w: SQL[] = [sql`e.created_at >= now() - make_interval(days => ${f.days}::int)`];
    if (f.module) w.push(sql`e.audience = ${f.module}`);
    if (f.skill) w.push(sql`e.skills @> ${JSON.stringify([f.skill])}::jsonb`);
    if (f.company) w.push(sql`e.company_id = ${f.company}::uuid`);
    if (f.user) w.push(sql`e.identity_id = ${f.user}::uuid`);
    if (f.model) w.push(sql`e.model = ${f.model}`);
    const where = sql.join(w, sql` AND `);
    const pending = sql`NOT e.helped AND e.reviewed_at IS NULL`;
    const show = f.result === "pending" ? pending : f.result === "helped" ? sql`e.helped` : f.result === "notHelped" ? sql`NOT e.helped` : sql`true`;
    const tally = sql`count(*) FILTER (WHERE e.helped) AS helped, count(*) FILTER (WHERE NOT e.helped) AS not_helped`;
    const pair = (r: Row) => ({ helped: num(r.helped), notHelped: num(r.not_helped) });

    return this.tx(ctx, async (tx) => {
      const [summary] = await this.rows(tx, sql`WITH e AS (${base}) SELECT ${tally}, count(*) FILTER (WHERE ${pending}) AS pending FROM e WHERE ${where}`);
      const weekly = await this.rows(tx, sql`WITH e AS (${base}) SELECT date_trunc('week', e.created_at) AS week, ${tally} FROM e WHERE ${where} GROUP BY 1 ORDER BY 1`);
      const byModel = await this.rows(tx, sql`WITH e AS (${base}) SELECT e.model AS key, ${tally} FROM e WHERE ${where} GROUP BY 1 ORDER BY count(*) DESC LIMIT 6`);
      const bySkill = await this.rows(tx, sql`WITH e AS (${base}) SELECT s.value AS key, ${tally} FROM e, jsonb_array_elements_text(e.skills) s WHERE ${where} GROUP BY 1 ORDER BY count(*) DESC LIMIT 8`);
      // As opções dos filtros saem do que existe nas avaliações, sem o recorte atual.
      const companies = await this.rows(tx, sql`WITH e AS (${base}) SELECT DISTINCT e.company_id AS id, e.company AS name FROM e WHERE e.company_id IS NOT NULL ORDER BY 2`);
      const users = await this.rows(tx, sql`WITH e AS (${base}) SELECT DISTINCT e.identity_id AS id, e.person AS name FROM e ORDER BY 2`);
      const models = await this.rows(tx, sql`WITH e AS (${base}) SELECT DISTINCT e.model AS name FROM e WHERE e.model IS NOT NULL ORDER BY 1`);
      const items = await this.rows(tx, sql`WITH e AS (${base}) SELECT * FROM e WHERE ${where} AND ${show} ORDER BY e.created_at DESC, e.id DESC LIMIT 100`);
      const lab = await this.rows(tx, sql`
        SELECT verdict, count(*) AS n FROM ai_test_runs
        WHERE tenant_id = ${ctx.tenantId} AND verdict IS NOT NULL AND created_at >= now() - make_interval(days => ${f.days}::int) GROUP BY verdict`);
      return {
        summary: { ...pair(summary!), pending: num(summary!.pending) },
        weekly: weekly.map((r) => ({ week: iso(r.week)!, ...pair(r) })),
        byModel: byModel.map((r) => ({ key: (r.key as string | null) ?? null, ...pair(r) })),
        bySkill: bySkill.map((r) => ({ key: String(r.key), ...pair(r) })),
        lab: Object.fromEntries(lab.map((r) => [String(r.verdict), num(r.n)])) as Record<string, number>,
        options: {
          companies: companies.map((r) => ({ id: String(r.id), name: String(r.name) })),
          users: users.map((r) => ({ id: String(r.id), name: (r.name as string | null) ?? "—" })),
          models: models.map((r) => String(r.name)),
        },
        items: items.map((r) => ({
          id: String(r.id), audience: r.audience as "staff" | "portal", helped: r.helped === true, correction: r.correction as string | null,
          question: String(r.question), answer: String(r.answer), reviewedAt: iso(r.reviewed_at), createdAt: iso(r.created_at)!,
          person: r.person as string | null, company: r.company as string | null, model: r.model as string | null, skills: r.skills as string[],
        })),
      };
    });
  }

  /** O que aconteceu numa execução. O texto das conversas continua privado. */
  detail(ctx: TenantCtx, id: string) {
    return this.tx(ctx, async (tx) => {
      const [run] = await this.rows(tx, sql`SELECT id, kind, provider, prompt_version, status, output FROM ai_runs WHERE tenant_id = ${ctx.tenantId} AND id = ${id}::uuid`);
      if (!run) throw notFound("run");
      const chat = String(run.kind).endsWith("_chat");
      const output = (run.output ?? {}) as Record<string, unknown>;
      const events = await this.rows(tx, sql`
        SELECT e.action, e.actor_type, i.name AS actor, e.created_at FROM audit_events e LEFT JOIN identities i ON i.id = e.actor_id
        WHERE e.tenant_id = ${ctx.tenantId} AND e.metadata->>'runId' = ${id} ORDER BY e.id LIMIT 30`);
      const [fb] = await this.rows(tx, sql`
        SELECT f.helped, f.correction FROM ai_messages m JOIN ai_feedback f ON f.tenant_id = m.tenant_id AND f.message_id = m.id
        WHERE m.tenant_id = ${ctx.tenantId} AND m.run_id = ${id}::uuid LIMIT 1`);
      return {
        promptVersion: String(run.prompt_version), provider: String(run.provider),
        proposals: chat && Array.isArray(output.proposals) ? (output.proposals as string[]) : [],
        // Triagem, artigo e processo: o que a IA sugeriu (sobre um chamado, não uma conversa).
        output: chat ? null : (run.output as Record<string, unknown> | null),
        events: events.map((e) => ({ action: String(e.action), actorType: String(e.actor_type), actor: e.actor as string | null, createdAt: iso(e.created_at)! })),
        feedback: fb ? { helped: fb.helped === true, correction: fb.correction as string | null } : null,
      };
    });
  }

  gaps(ctx: TenantCtx) {
    return this.tx(ctx, (tx) => knowledgeGaps(tx, ctx.tenantId));
  }

  async recommendations(ctx: TenantCtx) {
    const { items } = await this.ecosystem.insights(ctx);
    return this.tx(ctx, async (tx) => {
      const decided = await this.rows(tx, sql`
        SELECT d.key, d.status, d.evidence_count, d.postpone_until, d.ticket_id, d.decided_at, i.name AS decided_by, t.number AS ticket_number
        FROM ai_recommendations d LEFT JOIN identities i ON i.id = d.decided_by
        LEFT JOIN tickets t ON t.tenant_id = d.tenant_id AND t.id = d.ticket_id WHERE d.tenant_id = ${ctx.tenantId}`);
      const byKey = new Map(decided.map((d) => [String(d.key), d]));
      return {
        items: items.map((i) => {
          const id = `${i.key}:${i.detail ?? ""}`;
          const d = byKey.get(id);
          // A decisão vale até a situação piorar ou o adiamento vencer.
          const holds = !!d && (d.status !== "postponed" || new Date(d.postpone_until as string) > new Date())
            && i.count <= num(d.evidence_count) && !(i.lastAt && new Date(i.lastAt) > new Date(d.decided_at as string));
          return {
            ...i, id,
            decision: holds ? {
              status: d.status as (typeof STATUS)[keyof typeof STATUS], by: d.decided_by as string | null, at: iso(d.decided_at)!, until: iso(d.postpone_until),
              ticket: d.ticket_id ? { id: String(d.ticket_id), number: num(d.ticket_number) } : null,
            } : null,
          };
        }),
      };
    });
  }

  async decide(ctx: TenantCtx, input: Decision) {
    const item = (await this.recommendations(ctx)).items.find((i) => i.id === input.key);
    if (!item) throw notFound("recommendation");
    return this.tx(ctx, async (tx) => {
      const record = (action: string, metadata: Record<string, unknown>) => this.audit.record(tx, {
        tenantId: ctx.tenantId, actorType: "user", actorId: ctx.identityId, action, targetType: "ai_recommendation", targetId: ctx.tenantId, metadata, ip: ctx.ip,
      });
      if (input.action === "reopen") {
        await tx.delete(aiRecommendations).where(and(eq(aiRecommendations.tenantId, ctx.tenantId), eq(aiRecommendations.key, input.key)));
        await record("ai.recommendation_reopened", { name: input.title ?? item.key });
        return { ticket: null };
      }
      // Já virou tarefa: não abre um segundo chamado.
      if (input.action === "task" && item.decision?.ticket) return { ticket: item.decision.ticket };
      const ticket = input.action === "task"
        ? await this.ticketing.createInTx(tx, ctx, createTicketSchema.parse({ subject: input.title ?? item.key, description: input.description, type: "service_request" }))
        : null;
      const values = {
        status: STATUS[input.action], evidenceCount: item.count, decidedBy: ctx.identityId, decidedAt: new Date(),
        postponeUntil: input.action === "postpone" ? new Date(Date.now() + input.days * 86_400_000) : null, ticketId: ticket?.id ?? null,
      };
      await tx.insert(aiRecommendations).values({ tenantId: ctx.tenantId, key: input.key, ...values })
        .onConflictDoUpdate({ target: [aiRecommendations.tenantId, aiRecommendations.key], set: values });
      await record(`ai.recommendation_${STATUS[input.action]}`, { name: input.title ?? item.key, ...(ticket && { ticketId: ticket.id }) });
      return { ticket: ticket ? { id: ticket.id, number: ticket.number } : null };
    });
  }
}
