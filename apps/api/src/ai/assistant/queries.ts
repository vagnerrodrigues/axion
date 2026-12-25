import { Injectable } from "@nestjs/common";
import { sql, type SQL } from "drizzle-orm";
import { withContext, type Db } from "@axion/db";
import { z } from "zod";
import { mapDbError } from "../../common/errors.js";
import { MANAGERS, type TenantCtx } from "../../common/tenant.guard.js";
import { InjectDb } from "../../db/db.module.js";
import { PRIORITIES, STATUSES, TYPES } from "../../desk/tickets.schemas.js";

const day = z.iso.date();
export const ticketStatsSchema = z.object({
  group_by: z.enum(["none", "client", "assignee", "status", "priority", "type", "category", "month", "day"]).default("none"),
  created_from: day.optional().describe("Abertos a partir desta data (AAAA-MM-DD, inclusive)."),
  created_to: day.optional().describe("Abertos até esta data (inclusive)."),
  resolved_from: day.optional().describe("Resolvidos a partir desta data (inclusive)."),
  resolved_to: day.optional().describe("Resolvidos até esta data (inclusive)."),
  status: z.union([z.enum(STATUSES), z.literal("active")]).optional().describe("active = ainda não resolvidos, fechados nem cancelados."),
  priority: z.enum(PRIORITIES).optional(),
  type: z.enum(TYPES).optional(),
  client_id: z.uuid().optional(),
  assignee_id: z.uuid().optional(),
});
export const hoursStatsSchema = z.object({
  group_by: z.enum(["none", "client", "person", "month", "day"]).default("none"),
  from: day.describe("Data inicial (inclusive)."),
  to: day.describe("Data final (inclusive)."),
  client_id: z.uuid().optional(),
  person_id: z.uuid().optional(),
});

const MAX_GROUPS = 40;
type Row = Record<string, unknown>;

/** Totais que as telas não dão prontos. Roda com a RLS da pessoa; nada de SQL vindo do modelo. */
@Injectable()
export class AssistantQueries {
  constructor(@InjectDb() private readonly db: Db) {}

  private rows(ctx: TenantCtx, q: (zone: string) => SQL) {
    return withContext(this.db, { tenantId: ctx.tenantId, identityId: ctx.identityId }, async (tx) => {
      const [t] = (await tx.execute(sql`SELECT timezone FROM tenants WHERE id = ${ctx.tenantId}`)) as unknown as Row[];
      return (await tx.execute(q(String(t?.timezone ?? "America/Sao_Paulo")))) as unknown as Row[];
    }).catch(mapDbError);
  }

  async ticketStats(ctx: TenantCtx, f: z.infer<typeof ticketStatsSchema>) {
    const rows = await this.rows(ctx, (zone) => {
      const local = (col: SQL) => sql`(${col} AT TIME ZONE ${zone})`;
      const group = {
        none: sql`NULL::text`, client: sql`c.name`, assignee: sql`i.name`, status: sql`t.status::text`, priority: sql`t.priority::text`,
        type: sql`t.type::text`, category: sql`concat_ws(' › ', kg.name, kp.name, k.name)`,
        month: sql`to_char(${local(sql`t.created_at`)}, 'YYYY-MM')`, day: sql`to_char(${local(sql`t.created_at`)}, 'YYYY-MM-DD')`,
      }[f.group_by];
      const w: SQL[] = [sql`t.tenant_id = ${ctx.tenantId}`];
      if (f.created_from) w.push(sql`t.created_at >= (${f.created_from}::date::timestamp AT TIME ZONE ${zone})`);
      if (f.created_to) w.push(sql`t.created_at < ((${f.created_to}::date + 1)::timestamp AT TIME ZONE ${zone})`);
      if (f.resolved_from) w.push(sql`t.resolved_at >= (${f.resolved_from}::date::timestamp AT TIME ZONE ${zone})`);
      if (f.resolved_to) w.push(sql`t.resolved_at < ((${f.resolved_to}::date + 1)::timestamp AT TIME ZONE ${zone})`);
      if (f.status === "active") w.push(sql`t.status NOT IN ('resolved','closed','cancelled')`);
      else if (f.status) w.push(sql`t.status = ${f.status}`);
      if (f.priority) w.push(sql`t.priority = ${f.priority}`);
      if (f.type) w.push(sql`t.type = ${f.type}`);
      if (f.client_id) w.push(sql`t.client_org_id = ${f.client_id}`);
      if (f.assignee_id) w.push(sql`t.assignee_id = ${f.assignee_id}`);
      return sql`
        SELECT ${group} AS key, count(*)::int AS total,
          (count(*) FILTER (WHERE t.status NOT IN ('resolved','closed','cancelled')))::int AS active,
          (count(*) FILTER (WHERE t.resolved_at IS NOT NULL))::int AS resolved,
          (count(*) FILTER (WHERE t.resolution_breached OR (t.status NOT IN ('resolved','closed','cancelled')
             AND t.sla_paused_at IS NULL AND t.resolution_due_at < now())))::int AS sla_breached,
          round((avg(extract(epoch FROM t.resolved_at - t.created_at)) / 3600)::numeric, 1)::float AS avg_resolution_hours,
          (sum(count(*)) OVER ())::int AS grand_total, (count(*) OVER ())::int AS groups
        FROM tickets t
        LEFT JOIN client_orgs c ON c.tenant_id = t.tenant_id AND c.id = t.client_org_id
        LEFT JOIN identities i ON i.id = t.assignee_id
        LEFT JOIN service_categories k ON k.tenant_id = t.tenant_id AND k.id = t.category_id
        LEFT JOIN service_categories kp ON kp.tenant_id = k.tenant_id AND kp.id = k.parent_id
        LEFT JOIN service_categories kg ON kg.tenant_id = kp.tenant_id AND kg.id = kp.parent_id
        WHERE ${sql.join(w, sql` AND `)}
        GROUP BY 1 ORDER BY total DESC, key LIMIT ${MAX_GROUPS}`;
    });
    return {
      total: Number(rows[0]?.grand_total ?? 0), has_more: Number(rows[0]?.groups ?? 0) > rows.length,
      groups: rows.map(({ grand_total: _g, groups: _n, ...r }) => r),
    };
  }

  /** Horas apontadas. Quem não é gestor enxerga só as próprias. */
  async hoursStats(ctx: TenantCtx, f: z.infer<typeof hoursStatsSchema>) {
    const own = !MANAGERS.includes(ctx.role);
    const rows = await this.rows(ctx, () => {
      const group = {
        none: sql`NULL::text`, client: sql`c.name`, person: sql`i.name`,
        month: sql`to_char(e.work_date, 'YYYY-MM')`, day: sql`to_char(e.work_date, 'YYYY-MM-DD')`,
      }[f.group_by];
      const w: SQL[] = [sql`e.tenant_id = ${ctx.tenantId}`, sql`e.work_date BETWEEN ${f.from}::date AND ${f.to}::date`];
      if (own) w.push(sql`e.identity_id = ${ctx.identityId}`);
      else if (f.person_id) w.push(sql`e.identity_id = ${f.person_id}`);
      if (f.client_id) w.push(sql`e.client_org_id = ${f.client_id}`);
      return sql`
        SELECT ${group} AS key, round(sum(e.minutes) / 60.0, 2)::float AS hours,
          round(coalesce(sum(e.minutes) FILTER (WHERE e.billable), 0) / 60.0, 2)::float AS billable_hours,
          round(sum(sum(e.minutes)) OVER () / 60.0, 2)::float AS grand_total, (count(*) OVER ())::int AS groups
        FROM time_entries e
        LEFT JOIN client_orgs c ON c.tenant_id = e.tenant_id AND c.id = e.client_org_id
        LEFT JOIN identities i ON i.id = e.identity_id
        WHERE ${sql.join(w, sql` AND `)}
        GROUP BY 1 ORDER BY hours DESC, key LIMIT ${MAX_GROUPS}`;
    });
    return {
      scope: own ? "only_the_person_asking" : "whole_team", total_hours: Number(rows[0]?.grand_total ?? 0),
      has_more: Number(rows[0]?.groups ?? 0) > rows.length, groups: rows.map(({ grand_total: _g, groups: _n, ...r }) => r),
    };
  }
}
