import { Body, ConflictException, ForbiddenException, Controller, Get, Header, HttpCode, Injectable, Param, ParseUUIDPipe, Post, Put, Query } from "@nestjs/common";
import { and, asc, eq, getTableColumns, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import {
  clientOrgs, contractHourAdjustments, contractPeriods, contracts, identities, memberCosts, memberships, timeEntries,
  withContext, type Db, type Tx,
} from "@axion/db";
import { z } from "zod";
import { AuditService } from "../audit/audit.service.js";
import { mapDbError, notFound } from "../common/errors.js";
import { Ctx, MANAGERS, Roles, Tenant, type TenantCtx } from "../common/tenant.guard.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { InjectDb } from "../db/db.module.js";

type Contract = typeof contracts.$inferSelect;
type Closed = typeof contractPeriods.$inferSelect;

const iso = (d: Date) => d.toISOString().slice(0, 10);
const r2 = (n: number) => Math.round(n * 100) / 100;
const MAX_PERIODS = 240;

/** Todos os períodos de cobrança do contrato, do início até `until` (inclusive o período que contém `until`). */
export function contractPeriodsUntil(c: Pick<Contract, "billingPeriod" | "startsOn" | "endsOn">, until: string) {
  if (c.billingPeriod === "contract_total") return [{ from: c.startsOn, to: c.endsOn ?? "9999-12-31" }];
  const months = c.billingPeriod === "monthly" ? 1 : c.billingPeriod === "quarterly" ? 3 : 12;
  const start = new Date(`${c.startsOn}T00:00:00Z`);
  const out: { from: string; to: string }[] = [];
  for (let k = 0; k < MAX_PERIODS; k++) {
    const from = iso(new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + k * months, start.getUTCDate())));
    if (from > until || (c.endsOn && from > c.endsOn)) break;
    let to = iso(new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + (k + 1) * months, start.getUTCDate() - 1)));
    if (c.endsOn && to > c.endsOn) to = c.endsOn;
    out.push({ from, to });
  }
  return out;
}

export interface LedgerRow {
  periodStart: string; periodEnd: string; status: "closed" | "open" | "current";
  includedHours: number | null; carriedIn: number; adjustmentHours: number; usedHours: number; totalHours: number;
  overageHours: number; carriedOut: number; balance: number | null; revenue: number; cost: number; currency: string;
  closedAt?: Date; closedBy?: string | null;
}

/** Receita do período pelas regras do contrato. */
function revenueOf(c: Contract, used: number, overage: number) {
  if (c.type === "time_and_materials") return used * Number(c.hourlyRate ?? 0);
  return Number(c.recurringFee ?? 0) + overage * Number(c.overageRate ?? 0);
}

/**
 * Extrato do contrato período a período: incluídas + saldo anterior + avulsos − usadas.
 * Com rollover, o saldo positivo passa para o período seguinte; o que passa do disponível é excedente.
 * Períodos fechados valem pelo retrato gravado (o que foi faturado não muda).
 */
/** `until` limita os períodos calculados; `today` decide o que ainda está em curso. */
export async function ledger(tx: Tx, c: Contract, until: string, today = until): Promise<LedgerRow[]> {
  const periods = contractPeriodsUntil(c, until < today ? until : today);
  if (!periods.length) return [];
  const first = periods[0]!.from, last = periods.at(-1)!.to;
  const entries = await tx.select({
    workDate: timeEntries.workDate, minutes: timeEntries.minutes, billable: timeEntries.billable,
    rate: sql<string>`coalesce(${timeEntries.costRate}, ${memberCosts.hourlyCost}, 0)`,
  }).from(timeEntries)
    .leftJoin(memberCosts, and(eq(memberCosts.tenantId, timeEntries.tenantId), eq(memberCosts.identityId, timeEntries.identityId)))
    .where(and(eq(timeEntries.contractId, c.id), gte(timeEntries.workDate, first), lte(timeEntries.workDate, last)));
  const adjustments = await tx.select({ on: contractHourAdjustments.effectiveOn, hours: contractHourAdjustments.hours })
    .from(contractHourAdjustments).where(eq(contractHourAdjustments.contractId, c.id));
  const closed = new Map((await tx.select().from(contractPeriods).where(eq(contractPeriods.contractId, c.id))).map((p) => [p.periodStart, p]));

  const included = c.hoursIncluded != null ? Number(c.hoursIncluded) : null;
  let carry = 0;
  return periods.map((p) => {
    const snap = closed.get(p.from);
    if (snap) {
      carry = Number(snap.carriedOut);
      return fromSnapshot(snap);
    }
    const inP = entries.filter((e) => e.workDate >= p.from && e.workDate <= p.to);
    const used = inP.filter((e) => e.billable).reduce((s, e) => s + e.minutes, 0) / 60;
    const total = inP.reduce((s, e) => s + e.minutes, 0) / 60;
    const cost = inP.reduce((s, e) => s + (e.minutes * Number(e.rate)) / 60, 0);
    const adj = adjustments.filter((a) => a.on >= p.from && a.on <= p.to).reduce((s, a) => s + Number(a.hours), 0);
    const carriedIn = carry;
    const available = included === null ? null : included + carriedIn + adj;
    const overage = available === null ? 0 : Math.max(0, used - available);
    const carriedOut = c.rolloverHours && available !== null ? Math.max(0, available - used) : 0;
    carry = carriedOut;
    return {
      periodStart: p.from, periodEnd: p.to, status: p.to >= today ? "current" as const : "open" as const,
      includedHours: included, carriedIn: r2(carriedIn), adjustmentHours: r2(adj), usedHours: r2(used), totalHours: r2(total),
      overageHours: r2(overage), carriedOut: r2(carriedOut), balance: available === null ? null : r2(available - used),
      revenue: r2(revenueOf(c, used, overage)), cost: r2(cost), currency: c.currency,
    };
  });
}

function fromSnapshot(s: Closed): LedgerRow {
  const included = s.includedHours != null ? Number(s.includedHours) : null;
  const available = included === null ? null : included + Number(s.carriedIn) + Number(s.adjustmentHours);
  return {
    periodStart: s.periodStart, periodEnd: s.periodEnd, status: "closed", includedHours: included, carriedIn: Number(s.carriedIn),
    adjustmentHours: Number(s.adjustmentHours), usedHours: Number(s.usedHours), totalHours: Number(s.totalHours),
    overageHours: Number(s.overageHours), carriedOut: Number(s.carriedOut), balance: available === null ? null : r2(available - Number(s.usedHours)),
    revenue: Number(s.revenue), cost: Number(s.cost), currency: s.currency, closedAt: s.closedAt, closedBy: s.closedBy,
  };
}

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
export const costSchema = z.object({ hourlyCost: z.number().min(0).max(100_000).nullable() });
export const adjustmentSchema = z.object({
  effectiveOn: z.iso.date(), hours: z.number().min(-10_000).max(10_000).refine((v) => v !== 0, "zero"), reason: z.string().trim().min(3).max(500),
});
export const closeSchema = z.object({ periodStart: z.iso.date() });
type Adjustment = z.infer<typeof adjustmentSchema>;

const monthRange = (from: string, to: string) => {
  const [y, m] = to.split("-").map(Number) as [number, number];
  return { start: `${from}-01`, end: iso(new Date(Date.UTC(y, m, 0))) };
};
export const csvCell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  // aspas e proteção contra fórmula ao abrir no Excel
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s;
  return /[";\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

@Injectable()
export class FinanceService {
  constructor(@InjectDb() private readonly db: Db, private readonly audit: AuditService) {}

  private tx<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>) {
    return withContext(this.db, { tenantId: ctx.tenantId, identityId: ctx.identityId }, fn).catch(mapDbError);
  }
  private log(tx: Tx, ctx: TenantCtx, action: string, targetType: string, targetId: string, metadata?: Record<string, unknown>) {
    return this.audit.record(tx, { tenantId: ctx.tenantId, actorType: "user", actorId: ctx.identityId, action, targetType, targetId, metadata, ip: ctx.ip });
  }
  /** "Hoje" no fuso da organização. */
  private async today(tx: Tx, ctx: TenantCtx) {
    const [r] = await tx.execute(sql`SELECT to_char(now() AT TIME ZONE timezone, 'YYYY-MM-DD') AS d FROM tenants WHERE id = ${ctx.tenantId}`) as unknown as { d: string }[];
    return r?.d ?? iso(new Date());
  }
  private async contract(tx: Tx, id: string) {
    const [c] = await tx.select().from(contracts).where(eq(contracts.id, id)).limit(1);
    if (!c) throw notFound("contract");
    return c;
  }

  // ---- Custo/hora da equipe ----
  costs(ctx: TenantCtx) {
    // custo/hora é dado salarial: fica fora da sessão de suporte da plataforma
    if (ctx.support) throw new ForbiddenException({ code: "support_restricted" });
    return this.tx(ctx, (tx) => tx.select({
      identityId: memberships.identityId, name: identities.name, email: identities.email, role: memberships.role,
      hourlyCost: memberCosts.hourlyCost, updatedAt: memberCosts.updatedAt,
    }).from(memberships).innerJoin(identities, eq(identities.id, memberships.identityId))
      .leftJoin(memberCosts, and(eq(memberCosts.tenantId, memberships.tenantId), eq(memberCosts.identityId, memberships.identityId)))
      .where(isNull(memberships.deactivatedAt)).orderBy(asc(identities.name)));
  }

  setCost(ctx: TenantCtx, identityId: string, hourlyCost: number | null) {
    return this.tx(ctx, async (tx) => {
      if (hourlyCost === null) await tx.delete(memberCosts).where(eq(memberCosts.identityId, identityId));
      else await tx.insert(memberCosts).values({ tenantId: ctx.tenantId, identityId, hourlyCost: hourlyCost.toFixed(2), updatedBy: ctx.identityId })
        .onConflictDoUpdate({ target: [memberCosts.tenantId, memberCosts.identityId], set: { hourlyCost: hourlyCost.toFixed(2), updatedBy: ctx.identityId, updatedAt: new Date() } });
      // o valor não vai para a auditoria (dado salarial); só que mudou
      await this.log(tx, ctx, "member_cost.updated", "identity", identityId, { cleared: hourlyCost === null });
      return { identityId, hourlyCost: hourlyCost === null ? null : hourlyCost.toFixed(2) };
    });
  }

  // ---- Banco de horas ----
  statement(ctx: TenantCtx, id: string) {
    return this.tx(ctx, async (tx) => {
      const c = await this.contract(tx, id);
      const rows = await ledger(tx, c, await this.today(tx, ctx));
      const adjustments = await tx.select({ ...getTableColumns(contractHourAdjustments), createdByName: identities.name }).from(contractHourAdjustments)
        .leftJoin(identities, eq(identities.id, contractHourAdjustments.createdBy))
        .where(eq(contractHourAdjustments.contractId, id)).orderBy(asc(contractHourAdjustments.effectiveOn));
      const [client] = await tx.select({ name: clientOrgs.name }).from(clientOrgs).where(eq(clientOrgs.id, c.clientOrgId));
      return { contract: { ...c, clientName: client?.name ?? null }, periods: rows.reverse(), adjustments };
    });
  }

  addAdjustment(ctx: TenantCtx, id: string, input: Adjustment) {
    return this.tx(ctx, async (tx) => {
      await this.contract(tx, id);
      const [closed] = await tx.select({ id: contractPeriods.id }).from(contractPeriods)
        .where(and(eq(contractPeriods.contractId, id), lte(contractPeriods.periodStart, input.effectiveOn), gte(contractPeriods.periodEnd, input.effectiveOn))).limit(1);
      if (closed) throw new ConflictException({ code: "period_closed" });
      const [a] = await tx.insert(contractHourAdjustments).values({ tenantId: ctx.tenantId, contractId: id, effectiveOn: input.effectiveOn,
        hours: input.hours.toFixed(2), reason: input.reason, createdBy: ctx.identityId }).returning();
      await this.log(tx, ctx, "contract.hours_adjusted", "contract", id, { hours: input.hours, effectiveOn: input.effectiveOn, reason: input.reason });
      return a!;
    });
  }

  /** Contratos ativos com horas contratadas: período atual, saldo e alerta. */
  hourBanks(ctx: TenantCtx) {
    return this.tx(ctx, async (tx) => {
      const today = await this.today(tx, ctx);
      const list = await tx.select({ c: contracts, clientName: clientOrgs.name }).from(contracts)
        .innerJoin(clientOrgs, eq(clientOrgs.id, contracts.clientOrgId))
        .where(and(eq(contracts.status, "active"), sql`${contracts.hoursIncluded} IS NOT NULL`)).orderBy(asc(clientOrgs.name));
      const out = [];
      for (const { c, clientName } of list) {
        const rows = await ledger(tx, c, today);
        const cur = rows.at(-1);
        if (!cur) continue;
        const available = (cur.includedHours ?? 0) + cur.carriedIn + cur.adjustmentHours;
        const ratio = available > 0 ? cur.usedHours / available : cur.usedHours > 0 ? 1 : 0;
        out.push({
          contractId: c.id, code: c.code, name: c.name, type: c.type, clientName, rollover: c.rolloverHours, current: cur, available: r2(available),
          usageRatio: r2(ratio), alert: ratio >= 1 ? "exceeded" : ratio >= 0.8 ? "warning" : "ok",
          pendingClose: rows.filter((r) => r.status === "open").length,
        });
      }
      return out;
    });
  }

  // ---- Fechamento ----
  /** Períodos que terminam no mês: retrato (fechado) ou prévia (aberto). */
  closing(ctx: TenantCtx, m: string) {
    return this.tx(ctx, async (tx) => {
      const today = await this.today(tx, ctx);
      const { start, end } = monthRange(m, m);
      const list = await tx.select({ c: contracts, clientName: clientOrgs.name }).from(contracts)
        .innerJoin(clientOrgs, eq(clientOrgs.id, contracts.clientOrgId))
        .where(and(inArray(contracts.status, ["active", "ended", "suspended"]), lte(contracts.startsOn, end))).orderBy(asc(clientOrgs.name));
      const out = [];
      for (const { c, clientName } of list) {
        const rows = await ledger(tx, c, end, today);
        for (const p of rows.filter((r) => r.periodEnd >= start && r.periodEnd <= end))
          out.push({ contractId: c.id, code: c.code, name: c.name, type: c.type, clientName, externalRef: c.externalRef, ...p });
      }
      return out;
    });
  }

  /** Fecha o período (e os anteriores ainda abertos, em ordem): aprova e marca as horas como faturadas, grava o retrato. */
  close(ctx: TenantCtx, id: string, periodStart: string) {
    return this.tx(ctx, async (tx) => {
      const c = await this.contract(tx, id);
      const today = await this.today(tx, ctx);
      const rows = await ledger(tx, c, today);
      const target = rows.find((r) => r.periodStart === periodStart);
      if (!target) throw notFound("period");
      if (target.status === "closed") throw new ConflictException({ code: "already_closed" });
      if (target.periodEnd >= today) throw new ConflictException({ code: "period_not_ended" });
      const toClose = rows.filter((r) => r.status === "open" && r.periodStart <= periodStart);
      const now = new Date();
      for (const p of toClose) {
        await tx.update(timeEntries).set({ approvedBy: sql`coalesce(${timeEntries.approvedBy}, ${ctx.identityId}::uuid)`, approvedAt: sql`coalesce(${timeEntries.approvedAt}, now())`, invoicedAt: now })
          .where(and(eq(timeEntries.contractId, id), gte(timeEntries.workDate, p.periodStart), lte(timeEntries.workDate, p.periodEnd)));
        await tx.insert(contractPeriods).values({
          tenantId: ctx.tenantId, contractId: id, periodStart: p.periodStart, periodEnd: p.periodEnd,
          includedHours: p.includedHours?.toFixed(2) ?? null, carriedIn: p.carriedIn.toFixed(2), adjustmentHours: p.adjustmentHours.toFixed(2),
          usedHours: p.usedHours.toFixed(2), totalHours: p.totalHours.toFixed(2), overageHours: p.overageHours.toFixed(2), carriedOut: p.carriedOut.toFixed(2),
          revenue: p.revenue.toFixed(2), cost: p.cost.toFixed(2), currency: p.currency, closedBy: ctx.identityId,
        });
        await this.log(tx, ctx, "contract.period_closed", "contract", id, { periodStart: p.periodStart, periodEnd: p.periodEnd, revenue: p.revenue, overageHours: p.overageHours });
      }
      return { closed: toClose.map((p) => p.periodStart) };
    });
  }

  /** Reabre só o último período fechado (o saldo dos seguintes depende dele). */
  reopen(ctx: TenantCtx, id: string, periodStart: string) {
    return this.tx(ctx, async (tx) => {
      const [latest] = await tx.select().from(contractPeriods).where(eq(contractPeriods.contractId, id)).orderBy(sql`${contractPeriods.periodStart} DESC`).limit(1);
      if (!latest || latest.periodStart !== periodStart) throw new ConflictException({ code: "not_latest_closed" });
      await tx.delete(contractPeriods).where(eq(contractPeriods.id, latest.id));
      await tx.update(timeEntries).set({ invoicedAt: null })
        .where(and(eq(timeEntries.contractId, id), gte(timeEntries.workDate, latest.periodStart), lte(timeEntries.workDate, latest.periodEnd)));
      await this.log(tx, ctx, "contract.period_reopened", "contract", id, { periodStart, revenue: latest.revenue });
      return { reopened: periodStart };
    });
  }

  async closingCsv(ctx: TenantCtx, m: string) {
    const rows = (await this.closing(ctx, m)).filter((r) => r.status === "closed");
    const head = ["cliente", "contrato", "codigo", "ref_externa", "inicio", "fim", "horas_incluidas", "saldo_anterior", "avulsos", "horas_usadas", "excedente", "saldo_seguinte", "receita", "custo", "moeda"];
    const lines = rows.map((r) => [r.clientName, r.name, r.code, r.externalRef, r.periodStart, r.periodEnd, r.includedHours, r.carriedIn, r.adjustmentHours,
      r.usedHours, r.overageHours, r.carriedOut, r.revenue.toFixed(2), r.cost.toFixed(2), r.currency].map(csvCell).join(";"));
    // BOM para o Excel abrir acentos corretamente
    return `\uFEFF${[head.join(";"), ...lines].join("\r\n")}\r\n`;
  }

  // ---- Rentabilidade ----
  profitability(ctx: TenantCtx, from: string, to: string) {
    return this.tx(ctx, async (tx) => {
      const today = await this.today(tx, ctx);
      const { start, end } = monthRange(from, to);
      const cs = await tx.select({ c: contracts, clientName: clientOrgs.name }).from(contracts)
        .innerJoin(clientOrgs, eq(clientOrgs.id, contracts.clientOrgId)).where(lte(contracts.startsOn, end));
      const byClient = new Map<string, { clientId: string; clientName: string; revenue: number; cost: number; hours: number; billableHours: number; currency: string;
        contracts: { contractId: string; code: string; name: string; revenue: number; overageHours: number }[] }>();
      const client = (id: string, name: string, currency = "BRL") => {
        if (!byClient.has(id)) byClient.set(id, { clientId: id, clientName: name, revenue: 0, cost: 0, hours: 0, billableHours: 0, currency, contracts: [] });
        return byClient.get(id)!;
      };
      for (const { c, clientName } of cs) {
        const rows = (await ledger(tx, c, end, today)).filter((r) => r.periodStart >= start && r.periodStart <= end);
        if (!rows.length) continue;
        const k = client(c.clientOrgId, clientName, c.currency);
        const revenue = rows.reduce((s, r) => s + r.revenue, 0);
        k.revenue += revenue;
        k.contracts.push({ contractId: c.id, code: c.code, name: c.name, revenue: r2(revenue), overageHours: r2(rows.reduce((s, r) => s + r.overageHours, 0)) });
      }
      const rate = sql`coalesce(${timeEntries.costRate}, ${memberCosts.hourlyCost}, 0)`;
      const hours = await tx.select({
        clientOrgId: timeEntries.clientOrgId, clientName: clientOrgs.name, identityId: timeEntries.identityId, name: identities.name,
        minutes: sql<number>`sum(${timeEntries.minutes})::int`,
        billableMinutes: sql<number>`coalesce(sum(${timeEntries.minutes}) filter (where ${timeEntries.billable}), 0)::int`,
        cost: sql<string>`sum(${timeEntries.minutes} * ${rate} / 60.0)::numeric(14,2)::text`,
        uncosted: sql<number>`coalesce(sum(${timeEntries.minutes}) filter (where ${rate} = 0), 0)::int`,
      }).from(timeEntries)
        .leftJoin(memberCosts, and(eq(memberCosts.tenantId, timeEntries.tenantId), eq(memberCosts.identityId, timeEntries.identityId)))
        .leftJoin(clientOrgs, eq(clientOrgs.id, timeEntries.clientOrgId))
        .innerJoin(identities, eq(identities.id, timeEntries.identityId))
        .where(and(gte(timeEntries.workDate, start), lte(timeEntries.workDate, end)))
        .groupBy(timeEntries.clientOrgId, clientOrgs.name, timeEntries.identityId, identities.name);
      const people = new Map<string, { identityId: string; name: string; hours: number; billableHours: number; cost: number }>();
      let internalHours = 0, internalCost = 0, uncostedHours = 0;
      for (const h of hours) {
        const cost = Number(h.cost);
        uncostedHours += h.uncosted / 60;
        if (h.clientOrgId) {
          const k = client(h.clientOrgId, h.clientName ?? "—");
          k.cost += cost; k.hours += h.minutes / 60; k.billableHours += h.billableMinutes / 60;
        } else { internalHours += h.minutes / 60; internalCost += cost; }
        const p = people.get(h.identityId) ?? { identityId: h.identityId, name: h.name, hours: 0, billableHours: 0, cost: 0 };
        p.hours += h.minutes / 60; p.billableHours += h.billableMinutes / 60; p.cost += cost;
        people.set(h.identityId, p);
      }
      const clients = [...byClient.values()].map((k) => ({
        ...k, revenue: r2(k.revenue), cost: r2(k.cost), hours: r2(k.hours), billableHours: r2(k.billableHours), margin: r2(k.revenue - k.cost),
        marginPct: k.revenue > 0 ? r2(((k.revenue - k.cost) / k.revenue) * 100) : null,
        effectiveRate: k.billableHours > 0 ? r2(k.revenue / k.billableHours) : null,
      })).sort((a, b) => b.revenue - a.revenue);
      const revenue = clients.reduce((s, k) => s + k.revenue, 0);
      const cost = clients.reduce((s, k) => s + k.cost, 0) + internalCost;
      return {
        range: { from: start, to: end },
        totals: { revenue: r2(revenue), cost: r2(cost), margin: r2(revenue - cost), marginPct: revenue > 0 ? r2(((revenue - cost) / revenue) * 100) : null,
          hours: r2(clients.reduce((s, k) => s + k.hours, 0) + internalHours), internalHours: r2(internalHours), uncostedHours: r2(uncostedHours) },
        clients,
        people: [...people.values()].map((p) => ({ ...p, hours: r2(p.hours), billableHours: r2(p.billableHours), cost: r2(p.cost),
          billablePct: p.hours > 0 ? r2((p.billableHours / p.hours) * 100) : null })).sort((a, b) => b.hours - a.hours),
      };
    });
  }
}

const uuid = new ParseUUIDPipe({ version: undefined });
const monthPipe = (v: string | undefined, fallback: string) => (v && month.safeParse(v).success ? v : fallback);
const thisMonth = () => iso(new Date()).slice(0, 7);

/** Área Business (dinheiro e horas): só admin e gestor. */
@Controller("business")
@Tenant(...MANAGERS)
export class FinanceController {
  constructor(private readonly svc: FinanceService) {}

  @Get("costs") costs(@Ctx() c: TenantCtx) { return this.svc.costs(c); }
  @Put("costs/:identityId")
  setCost(@Ctx() c: TenantCtx, @Param("identityId", uuid) id: string, @Body(new ZodPipe(costSchema)) b: { hourlyCost: number | null }) {
    return this.svc.setCost(c, id, b.hourlyCost);
  }
  @Get("hour-banks") hourBanks(@Ctx() c: TenantCtx) { return this.svc.hourBanks(c); }
  @Get("contracts/:id/statement") statement(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.statement(c, id); }
  @Post("contracts/:id/adjustments")
  adjust(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(adjustmentSchema)) b: Adjustment) { return this.svc.addAdjustment(c, id, b); }
  @Get("closing") closing(@Ctx() c: TenantCtx, @Query("month") m?: string) { return this.svc.closing(c, monthPipe(m, thisMonth())); }
  @Get("closing.csv") @Header("Content-Type", "text/csv; charset=utf-8") @Header("Cache-Control", "no-store")
  closingCsv(@Ctx() c: TenantCtx, @Query("month") m?: string) { return this.svc.closingCsv(c, monthPipe(m, thisMonth())); }
  @Post("contracts/:id/close") @HttpCode(200)
  close(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(closeSchema)) b: { periodStart: string }) { return this.svc.close(c, id, b.periodStart); }
  @Post("contracts/:id/reopen") @Roles("admin") @HttpCode(200)
  reopen(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(closeSchema)) b: { periodStart: string }) { return this.svc.reopen(c, id, b.periodStart); }
  @Get("profitability")
  profitability(@Ctx() c: TenantCtx, @Query("from") from?: string, @Query("to") to?: string) {
    const t = monthPipe(to, thisMonth());
    const f = monthPipe(from, t);
    return this.svc.profitability(c, f <= t ? f : t, t);
  }
}
