import { Injectable } from "@nestjs/common";
import { sql } from "drizzle-orm";
import { withContext, type Db, type Tx } from "@axion/db";
import { mapDbError } from "../common/errors.js";
import type { TenantCtx } from "../common/tenant.guard.js";
import { InjectDb } from "../db/db.module.js";

const ACTIVE = sql.raw(`status NOT IN ('resolved','closed','cancelled')`);

type Row = Record<string, unknown>;
const num = (v: unknown) => Number(v ?? 0);

/**
 * Indicadores do cockpit. "Hoje" e "mês" seguem o fuso da organização (tenants.timezone).
 * Tudo roda com RLS do tenant: os COUNT só enxergam as linhas dele.
 */
@Injectable()
export class InsightsService {
  constructor(@InjectDb() private readonly db: Db) {}

  private tx<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>) {
    return withContext(this.db, { tenantId: ctx.tenantId, identityId: ctx.identityId }, fn).catch(mapDbError);
  }

  cockpit(ctx: TenantCtx) {
    return this.tx(ctx, async (tx) => {
      const rows = async (q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as Row[];
      const [tz] = await rows(sql`SELECT timezone FROM tenants WHERE id = ${ctx.tenantId}`);
      const zone = String(tz?.timezone ?? "America/Sao_Paulo");
      // Início de hoje e do mês no fuso da organização, como timestamptz.
      const [b] = await rows(sql`
        SELECT date_trunc('day', now() AT TIME ZONE ${zone}) AT TIME ZONE ${zone} AS today,
               date_trunc('month', now() AT TIME ZONE ${zone}) AT TIME ZONE ${zone} AS month,
               (now() AT TIME ZONE ${zone})::date AS today_date,
               date_trunc('month', now() AT TIME ZONE ${zone})::date AS month_date`);
      const today = b!.today as Date, month = b!.month as Date;

      const [t] = await rows(sql`
        SELECT
          count(*) FILTER (WHERE ${ACTIVE})                                              AS open,
          count(*) FILTER (WHERE ${ACTIVE} AND assignee_id IS NULL)                      AS unassigned,
          count(*) FILTER (WHERE ${ACTIVE} AND assignee_id = ${ctx.identityId})         AS mine,
          count(*) FILTER (WHERE created_at >= ${today})                                AS opened_today,
          count(*) FILTER (WHERE resolved_at >= ${today})                               AS closed_today,
          count(*) FILTER (WHERE created_at >= ${month})                                AS opened_month,
          count(*) FILTER (WHERE resolved_at >= ${month})                               AS closed_month,
          count(*) FILTER (WHERE ${ACTIVE} AND sla_paused_at IS NULL AND (resolution_breached OR resolution_due_at < now())) AS breached,
          count(*) FILTER (WHERE ${ACTIVE} AND sla_paused_at IS NULL AND NOT resolution_breached
                            AND resolution_due_at >= now() AND resolution_due_at < now() + interval '4 hours') AS due_soon,
          count(*) FILTER (WHERE ${ACTIVE} AND priority = 'critical') AS p_critical,
          count(*) FILTER (WHERE ${ACTIVE} AND priority = 'high')     AS p_high,
          count(*) FILTER (WHERE ${ACTIVE} AND priority = 'medium')   AS p_medium,
          count(*) FILTER (WHERE ${ACTIVE} AND priority = 'low')      AS p_low,
          count(*)                                                    AS total
        FROM tickets`);

      const [c] = await rows(sql`SELECT count(*) FILTER (WHERE status = 'active') AS active, count(*) AS total FROM client_orgs`);
      const [h] = await rows(sql`
        SELECT
          coalesce(sum(minutes) FILTER (WHERE work_date = ${b!.today_date}), 0)                 AS today,
          coalesce(sum(minutes) FILTER (WHERE work_date >= ${b!.month_date}), 0)                AS month,
          coalesce(sum(minutes) FILTER (WHERE work_date >= ${b!.month_date} AND billable), 0)   AS month_billable,
          coalesce(sum(minutes) FILTER (WHERE work_date >= ${b!.month_date} AND identity_id = ${ctx.identityId}), 0) AS month_mine
        FROM time_entries`);
      const [ai] = await rows(sql`SELECT count(*) AS pending FROM ai_approvals WHERE status = 'pending' AND target_type <> 'conversation'`);

      // Últimos 90 dias por dia (fuso da organização): abertos, resolvidos, horas e backlog no fim do dia.
      // Backlog = criados até o fim do dia e ainda sem resolução nele (cancelados ficam fora: não guardam quando).
      const history = await rows(sql`
        WITH days AS (
          SELECT d::date AS d, (d::date + 1)::timestamp AT TIME ZONE ${zone} AS day_end
          FROM generate_series((now() AT TIME ZONE ${zone})::date - 89, (now() AT TIME ZONE ${zone})::date, interval '1 day') AS d
        ),
        o AS (SELECT (created_at AT TIME ZONE ${zone})::date AS d, count(*) AS n FROM tickets
              WHERE created_at >= now() - interval '91 days' GROUP BY 1),
        r AS (SELECT (resolved_at AT TIME ZONE ${zone})::date AS d, count(*) AS n FROM tickets
              WHERE resolved_at >= now() - interval '91 days' GROUP BY 1),
        m AS (SELECT work_date AS d, sum(minutes) AS n FROM time_entries
              WHERE work_date >= (now() AT TIME ZONE ${zone})::date - 89 GROUP BY 1)
        SELECT to_char(days.d, 'YYYY-MM-DD') AS day, coalesce(o.n, 0) AS opened, coalesce(r.n, 0) AS closed,
               coalesce(m.n, 0) AS minutes,
               (SELECT count(*) FROM tickets t
                 WHERE t.status <> 'cancelled' AND t.created_at < least(days.day_end, now())
                   AND (coalesce(t.resolved_at, t.closed_at) IS NULL OR coalesce(t.resolved_at, t.closed_at) >= least(days.day_end, now()))
                   AND days.d >= (now() AT TIME ZONE ${zone})::date - 13) AS backlog
        FROM days LEFT JOIN o ON o.d = days.d LEFT JOIN r ON r.d = days.d LEFT JOIN m ON m.d = days.d
        ORDER BY days.d`);

      // Tempo de resolução (corrido, criação → resolução) e satisfação: últimos 30 dias x 30 anteriores.
      const [q] = await rows(sql`
        SELECT
          avg(extract(epoch FROM resolved_at - created_at) / 60) FILTER (WHERE resolved_at >= now() - interval '30 days') AS avg_now,
          count(*) FILTER (WHERE resolved_at >= now() - interval '30 days') AS n_now,
          avg(extract(epoch FROM resolved_at - created_at) / 60)
            FILTER (WHERE resolved_at >= now() - interval '60 days' AND resolved_at < now() - interval '30 days') AS avg_prev,
          count(*) FILTER (WHERE csat_score IS NOT NULL AND resolved_at >= now() - interval '30 days') AS csat_n,
          count(*) FILTER (WHERE csat_score >= 4 AND resolved_at >= now() - interval '30 days') AS csat_pos,
          avg(csat_score) FILTER (WHERE resolved_at >= now() - interval '30 days') AS csat_avg,
          count(*) FILTER (WHERE csat_score IS NOT NULL AND resolved_at >= now() - interval '60 days' AND resolved_at < now() - interval '30 days') AS csat_prev_n,
          count(*) FILTER (WHERE csat_score >= 4 AND resolved_at >= now() - interval '60 days' AND resolved_at < now() - interval '30 days') AS csat_prev_pos
        FROM tickets WHERE resolved_at >= now() - interval '60 days'`);

      // Mesmo trecho do mês anterior (dia 1 até o dia de hoje), para comparar horas.
      const [hp] = await rows(sql`
        SELECT coalesce(sum(minutes), 0) AS prev FROM time_entries
        WHERE work_date >= (${b!.month_date}::date - interval '1 month')::date
          AND work_date <= (${b!.today_date}::date - interval '1 month')::date`);

      const topClients = await rows(sql`
        SELECT c.id, c.name, count(t.id) AS open,
          count(t.id) FILTER (WHERE t.sla_paused_at IS NULL AND (t.resolution_breached OR t.resolution_due_at < now())) AS breached,
          count(t.id) FILTER (WHERE t.priority = 'critical') AS critical,
          (SELECT array_agg(coalesce(x.n, 0) ORDER BY g.d)
             FROM generate_series((now() AT TIME ZONE ${zone})::date - 13, (now() AT TIME ZONE ${zone})::date, interval '1 day') AS g(d)
             LEFT JOIN (SELECT (created_at AT TIME ZONE ${zone})::date AS d, count(*) AS n FROM tickets
                        WHERE client_org_id = c.id AND created_at >= now() - interval '15 days' GROUP BY 1) x ON x.d = g.d::date) AS trend
        FROM tickets t JOIN client_orgs c ON c.tenant_id = t.tenant_id AND c.id = t.client_org_id
        WHERE t.status NOT IN ('resolved','closed','cancelled')
        GROUP BY c.id, c.name ORDER BY open DESC, breached DESC, c.name LIMIT 5`);

      const urgent = await rows(sql`
        SELECT id, number, subject, priority, status, resolution_due_at AS "resolutionDueAt", resolution_breached AS "resolutionBreached"
        FROM tickets
        WHERE ${ACTIVE} AND sla_paused_at IS NULL AND resolution_due_at IS NOT NULL
        ORDER BY resolution_breached DESC, resolution_due_at ASC LIMIT 6`);

      // Atenção agora: o que pede ação, do maior risco operacional para o menor.
      // Motivo principal: SLA estourado > SLA vence em 4 h > crítico > sem responsável > aguardando cliente.
      const attention = await rows(sql`
        SELECT * FROM (
          SELECT t.id, t.number, t.subject, t.priority, t.status, t.created_at AS "createdAt",
                 t.resolution_due_at AS "resolutionDueAt", t.assignee_id AS "assigneeId", c.name AS "clientName",
                 CASE
                   WHEN t.sla_paused_at IS NULL AND (t.resolution_breached OR t.resolution_due_at < now()) THEN 'breached'
                   WHEN t.sla_paused_at IS NULL AND t.resolution_due_at < now() + interval '4 hours' THEN 'due_soon'
                   WHEN t.priority = 'critical' THEN 'critical'
                   WHEN t.assignee_id IS NULL THEN 'unassigned'
                   WHEN t.status = 'pending_customer' THEN 'waiting'
                 END AS reason
          FROM tickets t LEFT JOIN client_orgs c ON c.tenant_id = t.tenant_id AND c.id = t.client_org_id
          WHERE t.status NOT IN ('resolved','closed','cancelled')
        ) a
        WHERE reason IS NOT NULL
        ORDER BY CASE reason WHEN 'breached' THEN 0 WHEN 'due_soon' THEN 1 WHEN 'critical' THEN 2 WHEN 'unassigned' THEN 3 ELSE 4 END,
                 CASE priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
                 "resolutionDueAt" ASC NULLS LAST, "createdAt" ASC
        LIMIT 6`);

      const hist = history.map((s) => ({
        day: String(s.day), opened: num(s.opened), closed: num(s.closed), hours: num(s.minutes) / 60, backlog: num(s.backlog),
      }));
      const nullable = (v: unknown) => (v == null ? null : Number(v));
      const pct = (pos: unknown, n: unknown) => (num(n) > 0 ? num(pos) / num(n) : null);

      return {
        timezone: zone,
        tickets: {
          open: num(t!.open), unassigned: num(t!.unassigned), mine: num(t!.mine),
          openedToday: num(t!.opened_today), closedToday: num(t!.closed_today),
          openedMonth: num(t!.opened_month), closedMonth: num(t!.closed_month),
          breached: num(t!.breached), dueSoon: num(t!.due_soon), total: num(t!.total),
          byPriority: { critical: num(t!.p_critical), high: num(t!.p_high), medium: num(t!.p_medium), low: num(t!.p_low) },
        },
        clients: { active: num(c!.active), total: num(c!.total) },
        hours: {
          today: num(h!.today) / 60, month: num(h!.month) / 60,
          monthBillable: num(h!.month_billable) / 60, monthMine: num(h!.month_mine) / 60,
          prevMonthToDate: num(hp!.prev) / 60,
        },
        resolution: { avgMinutes: nullable(q!.avg_now), prevAvgMinutes: nullable(q!.avg_prev), resolved: num(q!.n_now) },
        csat: {
          rated: num(q!.csat_n), positive: pct(q!.csat_pos, q!.csat_n), average: nullable(q!.csat_avg),
          prevRated: num(q!.csat_prev_n), prevPositive: pct(q!.csat_prev_pos, q!.csat_prev_n),
        },
        ai: { pendingApprovals: num(ai!.pending) },
        // series: 14 dias (contrato anterior); history: 90 dias com horas e backlog (backlog só nos últimos 14).
        series: hist.slice(-14).map(({ day, opened, closed }) => ({ day, opened, closed })),
        history: hist.map((d, i) => (i >= hist.length - 14 ? d : { ...d, backlog: null })),
        topClients: topClients.map((r) => ({
          id: String(r.id), name: String(r.name), open: num(r.open), breached: num(r.breached), critical: num(r.critical),
          trend: ((r.trend as unknown[]) ?? []).map(num),
        })),
        urgent: urgent.map((r) => ({ ...r, number: num(r.number) })),
        attention: attention.map((r) => ({ ...r, number: num(r.number) })),
      };
    });
  }
}
