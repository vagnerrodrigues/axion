import { sql, type SQL } from "drizzle-orm";
import type { Tx } from "@axion/db";
import type { Role, TenantCtx } from "../common/tenant.guard.js";

/**
 * Catálogo de indicadores. Cada um diz de onde vêm os dados, como agregar, por onde pode ser
 * agrupado e quem pode ver. Todo SQL roda com RLS; o recorte por papel é o `scope` abaixo.
 */

export const TIME_DIMS = ["day", "week", "month"] as const;
export const DIMS = [...TIME_DIMS, "team", "assignee", "client", "type", "priority", "status", "channel", "category"] as const;
export type Dim = (typeof DIMS)[number];
export type Unit = "count" | "percent" | "minutes" | "hours" | "score" | "nps";
export type Group = "volume" | "sla" | "people" | "satisfaction" | "ai";

export interface Filters { teamId?: string; clientId?: string; typeId?: string; priority?: string; assigneeId?: string }
/** Início (incluído) e fim (excluído) do período, no fuso da organização. */
export interface Period { fromDay: string; toDay: string; from: string; to: string }

const ALL_STAFF: Role[] = ["admin", "manager", "coordinator", "technician"];
const LEADS: Role[] = ["admin", "manager", "coordinator"];
const MANAGERS: Role[] = ["admin", "manager"];

const TICKET_DIMS: Dim[] = [...DIMS];
const HOUR_DIMS: Dim[] = [...TIME_DIMS, "assignee", "team", "client", "type", "priority"];

interface Source { source: "tickets" | "hours" | "ai" | "feedback" | "portalChat" | "nps" }
export interface Metric extends Source {
  key: string;
  group: Group;
  unit: Unit;
  roles: Role[];
  dims: Dim[];
  /** Para a cor da variação: subir é bom, ruim ou tanto faz. */
  good: "up" | "down" | "neutral";
  /** Foto de agora: ignora o período. */
  snapshot?: boolean;
  /** Estoque no fim do período (backlog). */
  stock?: boolean;
  /** Coluna de data do chamado que põe a linha no período. */
  date?: "created_at" | "resolved_at";
  value?: SQL;
  where?: SQL;
}

const count = sql`count(*)::float`;
const minutesUntil = (col: string) => sql.raw(`avg(extract(epoch FROM t.${col} - t.created_at) / 60)::float`);
const share = (cond: string) => sql.raw(`(100.0 * count(*) FILTER (WHERE ${cond}) / nullif(count(*), 0))::float`);
const ACTIVE = sql.raw(`t.status NOT IN ('resolved','closed','cancelled')`);

export const METRICS: Metric[] = [
  { key: "opened", group: "volume", unit: "count", roles: ALL_STAFF, dims: TICKET_DIMS, good: "neutral", source: "tickets", date: "created_at", value: count },
  { key: "closed", group: "volume", unit: "count", roles: ALL_STAFF, dims: TICKET_DIMS.filter((d) => d !== "status"), good: "up", source: "tickets", date: "resolved_at", value: count },
  { key: "backlog", group: "volume", unit: "count", roles: ALL_STAFF, dims: TICKET_DIMS.filter((d) => d !== "status"), good: "down", source: "tickets", stock: true, value: count },
  { key: "sla_resolution", group: "sla", unit: "percent", roles: ALL_STAFF, dims: TICKET_DIMS.filter((d) => d !== "status"), good: "up", source: "tickets",
    date: "resolved_at", value: share("NOT t.resolution_breached"), where: sql`t.resolution_due_at IS NOT NULL` },
  { key: "sla_first_response", group: "sla", unit: "percent", roles: ALL_STAFF, dims: TICKET_DIMS, good: "up", source: "tickets",
    date: "created_at", value: share("NOT t.first_response_breached"),
    where: sql`t.first_response_due_at IS NOT NULL AND (t.first_responded_at IS NOT NULL OR t.first_response_breached OR t.first_response_due_at < now())` },
  { key: "sla_breached_open", group: "sla", unit: "count", roles: ALL_STAFF, dims: TICKET_DIMS.filter((d) => !TIME_DIMS.includes(d as never)), good: "down", source: "tickets",
    snapshot: true, value: count, where: sql`${ACTIVE} AND t.sla_paused_at IS NULL AND (t.resolution_breached OR t.resolution_due_at < now())` },
  { key: "first_response_time", group: "sla", unit: "minutes", roles: ALL_STAFF, dims: TICKET_DIMS, good: "down", source: "tickets",
    date: "created_at", value: minutesUntil("first_responded_at"), where: sql`t.first_responded_at IS NOT NULL` },
  { key: "resolution_time", group: "sla", unit: "minutes", roles: ALL_STAFF, dims: TICKET_DIMS.filter((d) => d !== "status"), good: "down", source: "tickets",
    date: "resolved_at", value: minutesUntil("resolved_at") },
  { key: "workload", group: "people", unit: "count", roles: ALL_STAFF, dims: ["assignee", "team", "priority", "status", "client"], good: "neutral", source: "tickets",
    snapshot: true, value: count, where: ACTIVE },
  { key: "hours", group: "people", unit: "hours", roles: ALL_STAFF, dims: HOUR_DIMS, good: "neutral", source: "hours", value: sql`(sum(e.minutes) / 60.0)::float` },
  { key: "hours_billable", group: "people", unit: "hours", roles: ALL_STAFF, dims: HOUR_DIMS, good: "up", source: "hours",
    value: sql`(sum(e.minutes) / 60.0)::float`, where: sql`e.billable` },
  { key: "csat", group: "satisfaction", unit: "percent", roles: ALL_STAFF, dims: TICKET_DIMS.filter((d) => d !== "status"), good: "up", source: "tickets",
    date: "resolved_at", value: share("t.csat_score >= 4"), where: sql`t.csat_score IS NOT NULL` },
  { key: "csat_score", group: "satisfaction", unit: "score", roles: ALL_STAFF, dims: TICKET_DIMS.filter((d) => d !== "status"), good: "up", source: "tickets",
    date: "resolved_at", value: sql`avg(t.csat_score)::float`, where: sql`t.csat_score IS NOT NULL` },
  { key: "nps", group: "satisfaction", unit: "nps", roles: LEADS, dims: [...TIME_DIMS, "client"], good: "up", source: "nps",
    value: sql`(100.0 * (count(*) FILTER (WHERE s.score >= 9) - count(*) FILTER (WHERE s.score <= 6)) / nullif(count(*), 0))::float` },
  { key: "ai_runs", group: "ai", unit: "count", roles: MANAGERS, dims: [...TIME_DIMS], good: "neutral", source: "ai", value: count },
  { key: "ai_resolution", group: "ai", unit: "percent", roles: MANAGERS, dims: [...TIME_DIMS], good: "up", source: "portalChat",
    value: sql`(100.0 * count(*) FILTER (WHERE NOT x.ticketed) / nullif(count(*), 0))::float` },
  { key: "ai_helped", group: "ai", unit: "percent", roles: MANAGERS, dims: [...TIME_DIMS], good: "up", source: "feedback",
    value: sql`(100.0 * count(*) FILTER (WHERE f.helped) / nullif(count(*), 0))::float` },
];

export const metricByKey = (key: string) => METRICS.find((m) => m.key === key);
export const metricsFor = (role: Role) => METRICS.filter((m) => m.roles.includes(role));

export interface Point { key: string; label: string | null; value: number | null; n: number }
export interface Result { total: number | null; n: number; rows: Point[] }

/** Técnico vê o que é dele ou das equipes dele; horas, só as próprias. */
function scope(ctx: TenantCtx, m: Metric): SQL {
  if (ctx.role !== "technician") return sql`true`;
  if (m.source === "hours") return sql`e.identity_id = ${ctx.identityId}`;
  return sql`(t.assignee_id = ${ctx.identityId} OR t.team_id IN (SELECT team_id FROM team_members WHERE identity_id = ${ctx.identityId}))`;
}

function filterSql(m: Metric, f: Filters): SQL {
  const w: SQL[] = [sql`true`];
  if (m.source === "nps") {
    if (f.clientId) w.push(sql`s.client_org_id = ${f.clientId}`);
  } else if (m.source === "tickets" || m.source === "hours") {
    if (f.teamId) w.push(sql`t.team_id = ${f.teamId}`);
    if (f.typeId) w.push(sql`t.type_id = ${f.typeId}`);
    if (f.priority) w.push(sql`t.priority = ${f.priority}`);
    if (f.clientId) w.push(m.source === "hours" ? sql`coalesce(e.client_org_id, t.client_org_id) = ${f.clientId}` : sql`t.client_org_id = ${f.clientId}`);
    if (f.assigneeId) w.push(m.source === "hours" ? sql`e.identity_id = ${f.assigneeId}` : sql`t.assignee_id = ${f.assigneeId}`);
  }
  return sql.join(w, sql` AND `);
}

/** Chave, rótulo e junção de cada agrupamento. Rótulo null = o front traduz a chave. */
function groupBy(m: Metric, dim: Exclude<Dim, "day" | "week" | "month">): { key: SQL; label: SQL; join: SQL } {
  const none = sql``;
  const person = m.source === "hours" ? sql`e.identity_id` : sql`t.assignee_id`;
  const client = m.source === "hours" ? sql`coalesce(e.client_org_id, t.client_org_id)` : m.source === "nps" ? sql`s.client_org_id` : sql`t.client_org_id`;
  switch (dim) {
    case "team": return { key: sql`t.team_id`, label: sql`g.name`, join: sql`LEFT JOIN teams g ON g.id = t.team_id` };
    case "assignee": return { key: person, label: sql`g.name`, join: sql`LEFT JOIN identities g ON g.id = ${person}` };
    case "client": return { key: client, label: sql`g.name`, join: sql`LEFT JOIN client_orgs g ON g.id = ${client}` };
    case "category": return { key: sql`t.category_id`, label: sql`g.name`, join: sql`LEFT JOIN service_categories g ON g.id = t.category_id` };
    case "type": return { key: sql`coalesce(t.type_id::text, t.type::text)`, label: sql`g.name`, join: sql`LEFT JOIN ticket_types g ON g.id = t.type_id` };
    case "priority": return { key: sql`t.priority`, label: sql`NULL::text`, join: none };
    case "status": return { key: sql`t.status`, label: sql`NULL::text`, join: none };
    case "channel": return { key: sql`t.channel`, label: sql`NULL::text`, join: none };
  }
}

/** Linhas do indicador: tabela, data que entra no período e condições. */
function base(ctx: TenantCtx, m: Metric, f: Filters) {
  const zone = sql`(SELECT timezone FROM tenants WHERE id = ${ctx.tenantId})`;
  const where = sql`${filterSql(m, f)} AND ${m.where ?? sql`true`}`;
  switch (m.source) {
    case "hours": return { from: sql`time_entries e LEFT JOIN tickets t ON t.tenant_id = e.tenant_id AND t.id = e.ticket_id`, day: sql`e.work_date`, where: sql`${where} AND ${scope(ctx, m)}` };
    case "ai": return { from: sql`ai_runs r`, day: sql`(r.created_at AT TIME ZONE ${zone})::date`, where };
    case "feedback": return { from: sql`ai_feedback f`, day: sql`(f.created_at AT TIME ZONE ${zone})::date`, where };
    // Conversa do portal com a IA que não virou chamado confirmado = resolvida sem a equipe.
    case "portalChat": return {
      from: sql`(SELECT r.target_id, min(r.created_at) AS created_at,
          EXISTS (SELECT 1 FROM ai_approvals a WHERE a.target_type = 'conversation' AND a.target_id = r.target_id
                   AND a.action = 'portal.create_ticket' AND a.status = 'approved') AS ticketed
        FROM ai_runs r WHERE r.kind = 'portal_chat' GROUP BY r.target_id) x`,
      day: sql`(x.created_at AT TIME ZONE ${zone})::date`, where,
    };
    case "nps": return { from: sql`surveys s`, day: sql`(s.answered_at AT TIME ZONE ${zone})::date`, where: sql`${where} AND s.kind = 'nps' AND s.answered_at IS NOT NULL AND s.score IS NOT NULL` };
    default: return {
      from: sql`tickets t`,
      day: m.date ? sql.raw(`t.${m.date}`) : sql`t.created_at`,
      where: sql`${where} AND ${scope(ctx, m)}`,
    };
  }
}

const rowsOf = async <T>(tx: Tx, q: SQL) => (await tx.execute(q)) as unknown as T[];

/** NPS depende da tabela de pesquisas; até ela existir o indicador aparece como "ainda sem coleta". */
export async function isAvailable(tx: Tx, m: Metric) {
  if (m.source !== "nps") return true;
  const [r] = await rowsOf<{ ok: boolean }>(tx, sql`SELECT to_regclass('public.surveys') IS NOT NULL AS ok`);
  return !!r?.ok;
}

export async function runMetric(tx: Tx, ctx: TenantCtx, m: Metric, p: Period, f: Filters, dim: Dim | null): Promise<Result> {
  const b = base(ctx, m, f);
  const value = m.value!;
  const num = (v: unknown) => (v == null ? null : Math.round(Number(v) * 100) / 100);
  const empty = m.unit === "count" || m.unit === "hours" ? 0 : null;

  // Chamados usam timestamp (índice); as outras fontes já reduzem para o dia local.
  const inPeriod = m.snapshot ? sql`true`
    : m.stock ? stockAt(sql`${p.to}::timestamptz`)
    : m.source === "tickets" ? sql`${b.day} >= ${p.from}::timestamptz AND ${b.day} < ${p.to}::timestamptz`
    : sql`${b.day} >= ${p.fromDay}::date AND ${b.day} <= ${p.toDay}::date`;

  const [all] = await rowsOf<{ v: unknown; n: unknown }>(tx, sql`SELECT ${value} AS v, count(*) AS n FROM ${b.from} WHERE ${b.where} AND ${inPeriod}`);
  const total = num(all?.v) ?? empty, n = Number(all?.n ?? 0);
  if (!dim) return { total, n, rows: [] };

  if (dim === "day" || dim === "week" || dim === "month") {
    const step = sql.raw(`interval '1 ${dim}'`), unit = sql.raw(`'${dim}'`);
    const buckets = sql`(SELECT g::date AS d FROM generate_series(date_trunc(${unit}, ${p.fromDay}::timestamp), ${p.toDay}::timestamp, ${step}) g) k`;
    const zone = sql`(SELECT timezone FROM tenants WHERE id = ${ctx.tenantId})`;
    let rows: { key: string; v: unknown; n: unknown }[];
    if (m.stock) {
      // Estoque no fim de cada intervalo (ou agora, no intervalo em andamento).
      const end = sql`least((k.d + ${step})::timestamp AT TIME ZONE ${zone}, ${p.to}::timestamptz)`;
      rows = await rowsOf(tx, sql`SELECT to_char(k.d, 'YYYY-MM-DD') AS key, x.v, x.n FROM ${buckets}
        CROSS JOIN LATERAL (SELECT ${value} AS v, count(*) AS n FROM ${b.from} WHERE ${b.where} AND ${stockAt(end)}) x ORDER BY k.d`);
    } else {
      const local = m.source === "tickets" ? sql`(${b.day} AT TIME ZONE ${zone})::date` : b.day;
      rows = await rowsOf(tx, sql`WITH a AS (
          SELECT date_trunc(${unit}, (${local})::timestamp)::date AS d, ${value} AS v, count(*) AS n
            FROM ${b.from} WHERE ${b.where} AND ${inPeriod} GROUP BY 1)
        SELECT to_char(k.d, 'YYYY-MM-DD') AS key, a.v, a.n FROM ${buckets} LEFT JOIN a ON a.d = k.d ORDER BY k.d`);
    }
    return { total, n, rows: rows.map((r) => ({ key: r.key, label: null, value: num(r.v) ?? empty, n: Number(r.n ?? 0) })) };
  }

  const g = groupBy(m, dim);
  const rows = await rowsOf<{ key: unknown; label: string | null; v: unknown; n: unknown }>(tx, sql`
    SELECT ${g.key} AS key, ${g.label} AS label, ${value} AS v, count(*) AS n FROM ${b.from} ${g.join}
     WHERE ${b.where} AND ${inPeriod} GROUP BY 1, 2 ORDER BY v DESC NULLS LAST, n DESC, 2 LIMIT 50`);
  return { total, n, rows: rows.map((r) => ({ key: r.key == null ? "none" : String(r.key), label: r.label, value: num(r.v), n: Number(r.n) })) };
}

/** Em aberto naquele instante: criado antes e ainda sem solução (cancelado não guarda quando saiu, fica fora). */
function stockAt(at: SQL) {
  return sql`t.status <> 'cancelled' AND t.created_at < ${at} AND (coalesce(t.resolved_at, t.closed_at) IS NULL OR coalesce(t.resolved_at, t.closed_at) >= ${at})`;
}
