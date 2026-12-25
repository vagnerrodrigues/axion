import { Injectable, Controller, Get, Query } from "@nestjs/common";
import { asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { identities, teams, tickets, ticketStatusSpans, withContext, type Db, type Tx } from "@axion/db";
import { mapDbError, notFound } from "../common/errors.js";
import { Ctx, Tenant, type TenantCtx } from "../common/tenant.guard.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { InjectDb } from "../db/db.module.js";
import { businessClock } from "./sla.js";
import { TicketsService } from "./tickets.service.js";

/** Status que entram no relatório: o que já terminou acumularia tempo para sempre. */
export const RUNNING = ["new", "open", "pending_customer", "pending_vendor", "on_hold"] as const;
type Running = (typeof RUNNING)[number];
const DAY = 86_400_000;

export const statusTimeSchema = z.object({
  /** Datas no fuso da organização, as duas incluídas. */
  from: z.iso.date(),
  to: z.iso.date(),
  teamId: z.union([z.uuid(), z.literal("none")]).optional(),
  assigneeId: z.union([z.uuid(), z.literal("none")]).optional(),
  clientId: z.uuid().optional(),
}).refine((q) => q.from <= q.to && Date.parse(q.to) - Date.parse(q.from) <= 366 * DAY, { path: ["to"], message: "invalid_period" });
type Filter = z.infer<typeof statusTimeSchema>;

interface Sum { minutes: number; businessMinutes: number; tickets: Set<string> }
const empty = (): Sum => ({ minutes: 0, businessMinutes: 0, tickets: new Set() });
const add = (s: Sum, ticket: string, minutes: number, businessMinutes: number) => { s.minutes += minutes; s.businessMinutes += businessMinutes; s.tickets.add(ticket); };
/** Média por chamado que passou pelo status, não por todos os chamados. */
const view = (s: Sum) => {
  const n = s.tickets.size;
  return { tickets: n, minutes: Math.round(s.minutes), businessMinutes: Math.round(s.businessMinutes),
    avgMinutes: n ? Math.round(s.minutes / n) : null, avgBusinessMinutes: n ? Math.round(s.businessMinutes / n) : null };
};

/** Quanto tempo os chamados ficaram em cada status, em tempo corrido e no horário de atendimento da política de SLA. */
@Injectable()
export class StatusTimeService {
  constructor(@InjectDb() private readonly db: Db, private readonly ticketsService: TicketsService) {}

  private tx<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>) {
    return withContext(this.db, { tenantId: ctx.tenantId, identityId: ctx.identityId }, fn).catch(mapDbError);
  }

  ofTicket(ctx: TenantCtx, id: string) {
    return this.tx(ctx, async (tx) => {
      const [t] = await tx.select({ slaPolicyId: tickets.slaPolicyId }).from(tickets).where(eq(tickets.id, id)).limit(1);
      if (!t) throw notFound("ticket");
      const rows = await tx.select({
        status: ticketStatusSpans.status, enteredAt: ticketStatusSpans.enteredAt, leftAt: ticketStatusSpans.leftAt,
        isEntry: ticketStatusSpans.isEntry, estimated: ticketStatusSpans.estimated, assigneeName: identities.name, teamName: teams.name,
      }).from(ticketStatusSpans)
        .leftJoin(identities, eq(identities.id, ticketStatusSpans.assigneeId)).leftJoin(teams, eq(teams.id, ticketStatusSpans.teamId))
        .where(eq(ticketStatusSpans.ticketId, id)).orderBy(asc(ticketStatusSpans.enteredAt), asc(ticketStatusSpans.id));
      const calendar = t.slaPolicyId ? await this.ticketsService.calendarOf(tx, id) : await this.ticketsService.defaultCalendar(tx);
      const now = new Date();
      const clock = businessClock(rows[0]?.enteredAt ?? now, now, calendar);
      const spans = rows.map(({ isEntry, ...r }) => {
        const end = r.leftAt ?? now;
        return { ...r, isEntry, minutes: Math.max(0, end.getTime() - r.enteredAt.getTime()) / 60_000, businessMinutes: clock(r.enteredAt, end) };
      });
      const statuses = [...new Set(spans.map((s) => s.status))].map((status) => {
        const own = spans.filter((s) => s.status === status);
        return { status, minutes: Math.round(own.reduce((n, s) => n + s.minutes, 0)), businessMinutes: Math.round(own.reduce((n, s) => n + s.businessMinutes, 0)),
          entries: own.filter((s) => s.isEntry).length, current: own.some((s) => !s.leftAt), estimated: own.some((s) => s.estimated) };
      });
      return { hasCalendar: !!calendar, statuses, spans: spans.map((s) => ({ ...s, minutes: Math.round(s.minutes), businessMinutes: Math.round(s.businessMinutes) })) };
    });
  }

  /** Só o tempo que caiu dentro do período. Cada trecho conta para a equipe e o responsável daquele momento. */
  report(ctx: TenantCtx, f: Filter) {
    return this.tx(ctx, async (tx) => {
      const rows = async <T>(q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
      const [p] = await rows<{ timezone: string; a: string; b: string }>(sql`
        SELECT timezone, extract(epoch FROM ${f.from}::date::timestamp AT TIME ZONE timezone) * 1000 AS a,
               least(extract(epoch FROM (${f.to}::date + 1)::timestamp AT TIME ZONE timezone), extract(epoch FROM now())) * 1000 AS b
          FROM tenants WHERE id = ${ctx.tenantId}`);
      const from = new Date(Number(p!.a)), to = new Date(Math.max(Number(p!.a), Number(p!.b)));
      const who = (col: ReturnType<typeof sql.raw>, v?: string) => (v === undefined ? sql`` : v === "none" ? sql`AND ${col} IS NULL` : sql`AND ${col} = ${v}`);
      const spans = await rows<{ ticket: string; status: Running; team: string | null; assignee: string | null; policy: string | null; a: string; b: string | null }>(sql`
        SELECT s.ticket_id AS ticket, s.status, s.team_id AS team, s.assignee_id AS assignee, k.sla_policy_id AS policy,
               extract(epoch FROM s.entered_at) * 1000 AS a, extract(epoch FROM s.left_at) * 1000 AS b
          FROM ticket_status_spans s JOIN tickets k ON k.tenant_id = s.tenant_id AND k.id = s.ticket_id
         WHERE s.tenant_id = ${ctx.tenantId} AND s.status IN ('new', 'open', 'pending_customer', 'pending_vendor', 'on_hold')
           AND s.entered_at < ${to.toISOString()}::timestamptz AND (s.left_at IS NULL OR s.left_at > ${from.toISOString()}::timestamptz)
           ${who(sql.raw("s.team_id"), f.teamId)} ${who(sql.raw("s.assignee_id"), f.assigneeId)} ${who(sql.raw("k.client_org_id"), f.clientId)}`);

      const policies = await rows<{ id: string; calendar_id: string | null; is_default: boolean }>(sql`SELECT id, calendar_id, is_default FROM sla_policies`);
      const clocks = new Map<string | null, ReturnType<typeof businessClock>>();
      for (const c of new Set([null, ...policies.map((x) => x.calendar_id)])) clocks.set(c, businessClock(from, to, await this.ticketsService.loadCalendar(tx, c)));
      const calendarOf = new Map<string | null, string | null>(policies.map((x) => [x.id, x.calendar_id]));
      calendarOf.set(null, policies.find((x) => x.is_default)?.calendar_id ?? null);

      const total = new Map<Running, Sum>(), teamSum = new Map<string | null, Map<Running, Sum>>(), personSum = new Map<string | null, Map<Running, Sum>>();
      const of = <K>(m: Map<K, Sum>, k: K) => m.get(k) ?? m.set(k, empty()).get(k)!;
      const group = (m: Map<string | null, Map<Running, Sum>>, k: string | null) => m.get(k) ?? m.set(k, new Map()).get(k)!;
      const seen = new Set<string>();
      for (const s of spans) {
        const a = new Date(Math.max(Number(s.a), from.getTime())), b = new Date(s.b === null ? to.getTime() : Math.min(Number(s.b), to.getTime()));
        const minutes = (b.getTime() - a.getTime()) / 60_000;
        const business = clocks.get(calendarOf.get(s.policy) ?? null)!(a, b);
        seen.add(s.ticket);
        for (const sum of [of(total, s.status), of(group(teamSum, s.team), s.status), of(group(personSum, s.assignee), s.status)]) add(sum, s.ticket, minutes, business);
      }
      const names = async (ids: (string | null)[], table: "teams" | "identities") => {
        const known = ids.filter((x): x is string => !!x);
        if (!known.length) return new Map<string, string>();
        return new Map((await rows<{ id: string; name: string }>(sql`SELECT id, name FROM ${sql.raw(table)} WHERE id IN (${sql.join(known.map((x) => sql`${x}::uuid`), sql`, `)})`)).map((r) => [r.id, r.name]));
      };
      const list = async (m: Map<string | null, Map<Running, Sum>>, table: "teams" | "identities") => {
        const name = await names([...m.keys()], table);
        return [...m].map(([id, by]) => ({
          id, name: id ? name.get(id) ?? null : null, tickets: new Set([...by.values()].flatMap((s) => [...s.tickets])).size,
          statuses: Object.fromEntries(RUNNING.map((s) => [s, view(by.get(s) ?? empty())])) as Record<Running, ReturnType<typeof view>>,
        })).sort((x, y) => (x.id ? 0 : 1) - (y.id ? 0 : 1) || y.tickets - x.tickets || (x.name ?? "").localeCompare(y.name ?? ""));
      };
      return {
        from: f.from, to: f.to, timezone: p!.timezone, tickets: seen.size,
        statuses: RUNNING.map((status) => ({ status, ...view(total.get(status) ?? empty()) })),
        byTeam: await list(teamSum, "teams"), byAssignee: await list(personSum, "identities"),
      };
    });
  }
}

@Controller("reports")
@Tenant("admin", "manager", "coordinator")
export class ReportsController {
  constructor(private readonly svc: StatusTimeService) {}

  @Get("status-time") statusTime(@Ctx() c: TenantCtx, @Query(new ZodPipe(statusTimeSchema)) q: Filter) { return this.svc.report(c, q); }
}
