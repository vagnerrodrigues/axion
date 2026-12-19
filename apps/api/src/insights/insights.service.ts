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
      const [ai] = await rows(sql`SELECT count(*) AS pending FROM ai_approvals WHERE status = 'pending'`);

      // Últimos 14 dias: abertos x resolvidos por dia (fuso da organização).
      const series = await rows(sql`
        WITH days AS (
          SELECT generate_series((now() AT TIME ZONE ${zone})::date - 13, (now() AT TIME ZONE ${zone})::date, interval '1 day')::date AS d
        )
        SELECT to_char(d, 'YYYY-MM-DD') AS day,
          (SELECT count(*) FROM tickets WHERE (created_at AT TIME ZONE ${zone})::date = d)  AS opened,
          (SELECT count(*) FROM tickets WHERE (resolved_at AT TIME ZONE ${zone})::date = d) AS closed
        FROM days ORDER BY d`);

      const topClients = await rows(sql`
        SELECT c.id, c.name, count(t.id) AS open
        FROM tickets t JOIN client_orgs c ON c.tenant_id = t.tenant_id AND c.id = t.client_org_id
        WHERE t.status NOT IN ('resolved','closed','cancelled')
        GROUP BY c.id, c.name ORDER BY open DESC, c.name LIMIT 5`);

      const urgent = await rows(sql`
        SELECT id, number, subject, priority, status, resolution_due_at AS "resolutionDueAt", resolution_breached AS "resolutionBreached"
        FROM tickets
        WHERE ${ACTIVE} AND sla_paused_at IS NULL AND resolution_due_at IS NOT NULL
        ORDER BY resolution_breached DESC, resolution_due_at ASC LIMIT 6`);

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
        },
        ai: { pendingApprovals: num(ai!.pending) },
        series: series.map((s) => ({ day: String(s.day), opened: num(s.opened), closed: num(s.closed) })),
        topClients: topClients.map((r) => ({ id: String(r.id), name: String(r.name), open: num(r.open) })),
        urgent: urgent.map((r) => ({ ...r, number: num(r.number) })),
      };
    });
  }
}
