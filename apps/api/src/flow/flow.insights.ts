import { Injectable } from "@nestjs/common";
import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { flows, flowVersions, type Db, type Tx } from "@axion/db";
import { AuditService } from "../audit/audit.service.js";
import { notFound } from "../common/errors.js";
import type { Role, TenantCtx } from "../common/tenant.guard.js";
import { InjectDb } from "../db/db.module.js";
import { ItsmBase } from "../itsm/itsm.base.js";
import { requireModule } from "../platform/modules.js";

export const insightsSchema = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) });

/** Tempos em segundos corridos, do momento em que a etapa começou a esperar até a resposta. */
export interface StepStat {
  nodeId: string; name: string | null; kind: string; open: number; late: number; oldest: string | null;
  done: number; doneLate: number; avg: number | null; p90: number | null;
  /** Parte do tempo total do processo gasta nesta etapa, contando o que ainda espera: a maior é o gargalo. */
  share: number;
}
export interface OwnerStat { name: string | null; role: Role | null; team: boolean; external: boolean; open: number; late: number; oldest: string }
interface Totals { flowId: string; open: number; late: number; failed: number; started: number; completed: number; avg: number | null; prevCompleted: number; prevAvg: number | null }

const OPEN = sql`('queued', 'running', 'waiting', 'failed')`;

/** Onde os casos dos processos estão parando. Só leitura; as regras de isolamento valem pelas políticas do banco. */
@Injectable()
export class FlowInsights extends ItsmBase {
  constructor(@InjectDb() db: Db, audit: AuditService) { super(db, audit); }

  private on<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>) {
    return this.tx(ctx, async (tx) => { await requireModule(tx, ctx.tenantId, "flow"); return fn(tx); });
  }

  /** Um resumo por processo publicado, com a etapa que mais segura cada um. */
  overview(ctx: TenantCtx, days: number) {
    return this.on(ctx, async (tx) => {
      const list = await tx.select({ id: flows.id, name: flows.name, status: flows.status }).from(flows)
        .where(and(eq(flows.kind, "process"), sql`${flows.status} IN ('active', 'paused')`)).orderBy(flows.name);
      const [totals, steps] = [await this.totals(tx, days), await this.steps(tx, days)];
      return { days, items: list.map((f) => ({ ...f, ...one(totals.get(f.id)), slowest: worst(steps.get(f.id) ?? []) })) };
    });
  }

  /** Um processo por dentro, com o desenho que está valendo. */
  detail(ctx: TenantCtx, id: string, days: number) {
    return this.on(ctx, async (tx) => {
      const [f] = await tx.select({ id: flows.id, name: flows.name, status: flows.status, version: flowVersions.version, xml: flowVersions.xml }).from(flows)
        .innerJoin(flowVersions, eq(flowVersions.flowId, flows.id)).where(and(eq(flows.id, id), eq(flows.kind, "process"))).orderBy(desc(flowVersions.version)).limit(1);
      if (!f) throw notFound("flow");
      const only = sql`AND i.flow_id = ${id}`;
      const [totals, steps] = [await this.totals(tx, days, only), await this.steps(tx, days, only)];
      const owners = (await tx.execute(sql`
        SELECT coalesce(p.name, t.name) AS name, j.assignee_role AS role, (t.id IS NOT NULL) AS team, j.external, count(*)::int AS open,
          (count(*) FILTER (WHERE j.due_at < now()))::int AS late, min(j.created_at) AS oldest
        FROM flow_jobs j JOIN flow_instances i ON i.tenant_id = j.tenant_id AND i.id = j.instance_id
          LEFT JOIN identities p ON p.id = j.assignee_id LEFT JOIN teams t ON t.tenant_id = j.tenant_id AND t.id = j.assignee_team_id
        WHERE j.kind = 'task' AND j.status = 'waiting' ${only}
        GROUP BY j.external, j.assignee_id, j.assignee_team_id, j.assignee_role, p.name, t.name, t.id ORDER BY late DESC, open DESC, oldest LIMIT 50`)) as unknown as (Omit<OwnerStat, "oldest"> & { oldest: string | Date })[];
      const list = steps.get(id) ?? [];
      return { ...f, days, ...one(totals.get(id)), slowest: worst(list), steps: list, owners: owners.map((o) => ({ ...o, oldest: iso(o.oldest)! })) };
    });
  }

  private async totals(tx: Tx, days: number, only: SQL = sql``) {
    const cut = sql`now() - make_interval(days => ${days})`, before = sql`now() - make_interval(days => ${days * 2})`;
    const secs = sql`extract(epoch FROM i.finished_at - i.started_at)`;
    const rows = (await tx.execute(sql`
      SELECT i.flow_id AS "flowId", (count(*) FILTER (WHERE i.finished_at IS NULL))::int AS open, (count(*) FILTER (WHERE i.status = 'failed'))::int AS failed,
        (count(*) FILTER (WHERE i.finished_at IS NULL AND EXISTS (SELECT 1 FROM flow_jobs j WHERE j.tenant_id = i.tenant_id AND j.instance_id = i.id AND j.status = 'waiting' AND j.kind = 'task' AND j.due_at < now())))::int AS late,
        (count(*) FILTER (WHERE i.started_at >= ${cut}))::int AS started,
        (count(*) FILTER (WHERE i.status = 'completed' AND i.finished_at >= ${cut}))::int AS completed,
        (avg(${secs}) FILTER (WHERE i.status = 'completed' AND i.finished_at >= ${cut}))::float8 AS avg,
        (count(*) FILTER (WHERE i.status = 'completed' AND i.finished_at < ${cut}))::int AS "prevCompleted",
        (avg(${secs}) FILTER (WHERE i.status = 'completed' AND i.finished_at < ${cut}))::float8 AS "prevAvg"
      FROM flow_instances i JOIN flows f ON f.tenant_id = i.tenant_id AND f.id = i.flow_id
      WHERE f.kind = 'process' AND (i.finished_at IS NULL OR i.finished_at >= ${before} OR i.started_at >= ${cut}) ${only}
      GROUP BY i.flow_id`)) as unknown as Totals[];
    return new Map(rows.map((r) => [r.flowId, r]));
  }

  private async steps(tx: Tx, days: number, only: SQL = sql``) {
    const rows = (await tx.execute(sql`
      WITH j AS (
        SELECT i.flow_id, j.node_id, j.node_name, j.kind, j.created_at, j.due_at, j.finished_at, j.status IN ${OPEN} AS is_open,
          extract(epoch FROM coalesce(j.finished_at, now()) - j.created_at) AS secs
        FROM flow_jobs j JOIN flow_instances i ON i.tenant_id = j.tenant_id AND i.id = j.instance_id JOIN flows f ON f.tenant_id = i.tenant_id AND f.id = i.flow_id
        WHERE f.kind = 'process' AND (j.status IN ${OPEN} OR (j.status = 'done' AND j.finished_at >= now() - make_interval(days => ${days}))) ${only})
      SELECT flow_id AS "flowId", node_id AS "nodeId", (array_agg(node_name ORDER BY created_at DESC))[1] AS name, (array_agg(kind ORDER BY created_at DESC))[1] AS kind,
        (count(*) FILTER (WHERE is_open))::int AS open, (count(*) FILTER (WHERE is_open AND kind = 'task' AND due_at < now()))::int AS late, min(created_at) FILTER (WHERE is_open) AS oldest,
        (count(*) FILTER (WHERE NOT is_open))::int AS done, (count(*) FILTER (WHERE NOT is_open AND finished_at > due_at))::int AS "doneLate",
        (avg(secs) FILTER (WHERE NOT is_open))::float8 AS avg, (percentile_cont(0.9) WITHIN GROUP (ORDER BY secs) FILTER (WHERE NOT is_open))::float8 AS p90,
        coalesce(sum(secs) / nullif(sum(sum(secs)) OVER (PARTITION BY flow_id), 0), 0)::float8 AS share
      FROM j GROUP BY flow_id, node_id ORDER BY share DESC`)) as unknown as (Omit<StepStat, "oldest"> & { flowId: string; oldest: string | Date | null })[];
    const map = new Map<string, StepStat[]>();
    for (const { flowId, ...r } of rows) map.set(flowId, [...(map.get(flowId) ?? []), { ...r, oldest: iso(r.oldest) }]);
    return map;
  }
}

const iso = (d: string | Date | null) => (d ? new Date(d).toISOString() : null);
const one = (t: Totals | undefined): Omit<Totals, "flowId"> => {
  const { flowId: _, ...rest } = t ?? { flowId: "", open: 0, late: 0, failed: 0, started: 0, completed: 0, avg: null, prevCompleted: 0, prevAvg: null };
  return rest;
};
/** Espera programada não é gargalo: ela dura o que o desenho manda. */
const worst = (steps: StepStat[]) => { const s = steps.find((x) => x.kind !== "timer"); return s ? { nodeId: s.nodeId, name: s.name, share: s.share, open: s.open } : null; };
