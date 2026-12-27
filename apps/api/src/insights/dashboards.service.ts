import { BadRequestException, ForbiddenException, Injectable } from "@nestjs/common";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { dashboardRoleDefaults, dashboards, dashboardShares, identities, teamMembers, withContext, type Db, type Tx } from "@axion/db";
import { AuditService } from "../audit/audit.service.js";
import { mapDbError, notFound } from "../common/errors.js";
import { MANAGERS, withToken, type Role, type TenantCtx } from "../common/tenant.guard.js";
import { InjectDb } from "../db/db.module.js";
import type { DashboardInput, DataQuery } from "./dashboards.schemas.js";
import { isAvailable, metricByKey, metricsFor, runMetric, type Period } from "./metrics.js";
import { defaultTemplate, templatesFor, type Template } from "./templates.js";

const BUILTIN = "builtin:";
type Row = typeof dashboards.$inferSelect;
type Share = typeof dashboardShares.$inferSelect;

/**
 * Painéis e seus dados. O RLS separa as organizações; aqui fica quem, dentro dela, vê e edita cada painel.
 * Ver o painel não dá acesso a dado: cada número é recalculado com o papel de quem está olhando.
 */
@Injectable()
export class DashboardsService {
  constructor(@InjectDb() private readonly db: Db, private readonly audit: AuditService) {}

  private tx<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>) {
    return withContext(this.db, { tenantId: ctx.tenantId, identityId: ctx.identityId }, fn).catch(mapDbError);
  }

  private log(tx: Tx, ctx: TenantCtx, action: string, targetId: string, metadata?: Record<string, unknown>) {
    return this.audit.record(tx, { tenantId: ctx.tenantId, actorType: "user", actorId: ctx.identityId, action, targetType: "dashboard", targetId, metadata: withToken(ctx, metadata), ip: ctx.ip });
  }

  catalog(ctx: TenantCtx) {
    return this.tx(ctx, async (tx) => ({
      metrics: await Promise.all(metricsFor(ctx.role).map(async (m) => ({
        key: m.key, group: m.group, unit: m.unit, dims: m.dims, good: m.good, snapshot: !!m.snapshot, available: await isAvailable(tx, m),
      }))),
      scope: ctx.role === "technician" ? "own" as const : "all" as const,
    }));
  }

  data(ctx: TenantCtx, q: DataQuery) {
    const m = metricByKey(q.metric);
    if (!m) throw new BadRequestException({ code: "unknown_metric" });
    if (!m.roles.includes(ctx.role)) throw new ForbiddenException({ code: "forbidden_role" });
    if (q.groupBy && !m.dims.includes(q.groupBy)) throw new BadRequestException({ code: "invalid_group" });
    return this.tx(ctx, async (tx) => {
      const { period, previous } = await this.period(tx, ctx, q);
      if (!(await isAvailable(tx, m))) return { available: false as const, total: null, n: 0, rows: [], previous: null, period };
      const f = { teamId: q.teamId, clientId: q.clientId, typeId: q.typeId, priority: q.priority, assigneeId: q.assigneeId };
      const now = await runMetric(tx, ctx, m, period, f, q.groupBy ?? null);
      const before = q.groupBy || m.snapshot ? null : (await runMetric(tx, ctx, m, previous, f, null)).total;
      return { available: true as const, ...now, previous: before, period };
    });
  }

  /** Período pedido e o anterior de mesmo tamanho, no fuso da organização. */
  private async period(tx: Tx, ctx: TenantCtx, q: DataQuery): Promise<{ period: Period; previous: Period }> {
    const custom = q.period === "custom";
    const from = custom ? sql`${q.from}::date`
      : q.period === "month" ? sql`date_trunc('month', today)::date`
      : q.period === "prev_month" ? sql`(date_trunc('month', today) - interval '1 month')::date`
      : q.period === "12m" ? sql`(today - interval '12 months' + interval '1 day')::date`
      : sql`today - ${q.period === "7d" ? 6 : q.period === "90d" ? 89 : 29}::int`;
    const to = custom ? sql`${q.to}::date` : q.period === "prev_month" ? sql`(date_trunc('month', today) - interval '1 day')::date` : sql`today`;
    const [r] = (await tx.execute(sql`
      WITH z AS (SELECT timezone AS tz, (now() AT TIME ZONE timezone)::date AS today FROM tenants WHERE id = ${ctx.tenantId}),
      p AS (SELECT tz, ${from} AS a, ${to} AS b FROM z),
      q AS (SELECT tz, a, b, a - (b - a + 1) AS pa, a - 1 AS pb FROM p)
      SELECT a::text AS "fromDay", b::text AS "toDay", (a::timestamp AT TIME ZONE tz)::text AS "from",
             least((b + 1)::timestamp AT TIME ZONE tz, now())::text AS "to",
             pa::text AS "pFromDay", pb::text AS "pToDay", (pa::timestamp AT TIME ZONE tz)::text AS "pFrom",
             ((pb + 1)::timestamp AT TIME ZONE tz)::text AS "pTo"
        FROM q`)) as unknown as Record<string, string>[];
    return {
      period: { fromDay: r!.fromDay!, toDay: r!.toDay!, from: r!.from!, to: r!.to! },
      previous: { fromDay: r!.pFromDay!, toDay: r!.pToDay!, from: r!.pFrom!, to: r!.pTo! },
    };
  }

  private async myTeams(tx: Tx, ctx: TenantCtx) {
    const rows = await tx.select({ teamId: teamMembers.teamId }).from(teamMembers).where(eq(teamMembers.identityId, ctx.identityId));
    return new Set(rows.map((r) => r.teamId));
  }

  /** Vê: o dono, quem recebeu (papel ou equipe), todos quando é da organização, e o papel que o tem como padrão. */
  private canSee(ctx: TenantCtx, d: Row, shares: Share[], teams: Set<string>, defaults: Role[]) {
    if (d.ownerId === ctx.identityId || d.visibility === "org" || defaults.includes(ctx.role)) return true;
    if (d.visibility !== "shared") return false;
    return shares.some((s) => s.role === ctx.role || (!!s.teamId && teams.has(s.teamId)));
  }

  /** Edita: o dono; admin e gestor também editam o que já está compartilhado com eles. */
  private canEdit(ctx: TenantCtx, d: Row) {
    if (ctx.support) return false;
    return d.ownerId === ctx.identityId || (MANAGERS.includes(ctx.role) && d.visibility !== "private");
  }

  private async load(tx: Tx, ctx: TenantCtx) {
    const [list, shares, defaults, teams] = [
      await tx.select().from(dashboards).orderBy(asc(dashboards.name)),
      await tx.select().from(dashboardShares),
      await tx.select().from(dashboardRoleDefaults),
      await this.myTeams(tx, ctx),
    ];
    const of = (id: string) => ({ shares: shares.filter((s) => s.dashboardId === id), defaults: defaults.filter((x) => x.dashboardId === id).map((x) => x.role as Role) });
    const visible = list.filter((d) => this.canSee(ctx, d, of(d.id).shares, teams, of(d.id).defaults));
    return { visible, of, defaults };
  }

  private view(ctx: TenantCtx, d: Row, rel: { shares: Share[]; defaults: Role[] }, ownerName: string | null) {
    return {
      id: d.id, template: null as string | null, name: d.name, description: d.description, visibility: d.visibility,
      widgets: d.widgets, filters: d.filters, ownerName, mine: d.ownerId === ctx.identityId, canEdit: this.canEdit(ctx, d),
      teamIds: rel.shares.flatMap((s) => (s.teamId ? [s.teamId] : [])), roles: rel.shares.flatMap((s) => (s.role ? [s.role] : [])),
      defaultFor: rel.defaults,
    };
  }

  private builtin(t: Template) {
    return {
      id: `${BUILTIN}${t.key}`, template: t.key, name: "", description: "", visibility: "org" as const, widgets: t.widgets,
      filters: { period: t.period }, ownerName: null, mine: false, canEdit: false, teamIds: [], roles: [], defaultFor: [] as Role[],
    };
  }

  list(ctx: TenantCtx) {
    return this.tx(ctx, async (tx) => {
      const { visible, of, defaults } = await this.load(tx, ctx);
      const owners = visible.length ? await tx.select({ id: identities.id, name: identities.name }).from(identities).where(inArray(identities.id, visible.map((d) => d.ownerId))) : [];
      const items = [
        ...visible.map((d) => this.view(ctx, d, of(d.id), owners.find((o) => o.id === d.ownerId)?.name ?? null)),
        ...templatesFor(ctx.role).map((t) => this.builtin(t)),
      ];
      const chosen = defaults.find((x) => x.role === ctx.role)?.dashboardId;
      return { items, defaultId: chosen && items.some((i) => i.id === chosen) ? chosen : `${BUILTIN}${defaultTemplate(ctx.role)}` };
    });
  }

  private async find(tx: Tx, ctx: TenantCtx, id: string) {
    if (id.startsWith(BUILTIN)) {
      const t = templatesFor(ctx.role).find((x) => `${BUILTIN}${x.key}` === id);
      if (!t) throw notFound("dashboard");
      return { row: null, view: this.builtin(t) };
    }
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound("dashboard");
    const { visible, of } = await this.load(tx, ctx);
    const row = visible.find((d) => d.id === id);
    if (!row) throw notFound("dashboard"); // invisível e inexistente respondem igual
    const [o] = await tx.select({ name: identities.name }).from(identities).where(eq(identities.id, row.ownerId)).limit(1);
    return { row, view: this.view(ctx, row, of(id), o?.name ?? null) };
  }

  get(ctx: TenantCtx, id: string) {
    return this.tx(ctx, async (tx) => (await this.find(tx, ctx, id)).view);
  }

  /** Quem não é gestor nem coordenador só compartilha com as próprias equipes. */
  private async checkSharing(tx: Tx, ctx: TenantCtx, input: DashboardInput, current: Share[]) {
    if (ctx.role !== "technician") return;
    const teams = await this.myTeams(tx, ctx);
    const kept = new Set(current.map((s) => s.teamId));
    if (input.visibility === "org" || input.roles.length || input.teamIds.some((t) => !teams.has(t) && !kept.has(t))) {
      throw new ForbiddenException({ code: "share_not_allowed" });
    }
  }

  private async saveShares(tx: Tx, ctx: TenantCtx, id: string, input: DashboardInput) {
    await tx.delete(dashboardShares).where(eq(dashboardShares.dashboardId, id));
    if (input.visibility !== "shared") return;
    const rows = [
      ...[...new Set(input.teamIds)].map((teamId) => ({ tenantId: ctx.tenantId, dashboardId: id, teamId })),
      ...[...new Set(input.roles)].map((role) => ({ tenantId: ctx.tenantId, dashboardId: id, role })),
    ];
    if (rows.length) await tx.insert(dashboardShares).values(rows);
  }

  private values(input: DashboardInput) {
    const { name, description, visibility, widgets, filters } = input;
    return { name, description, visibility, widgets, filters };
  }

  create(ctx: TenantCtx, input: DashboardInput) {
    return this.tx(ctx, async (tx) => {
      await this.checkSharing(tx, ctx, input, []);
      const [d] = await tx.insert(dashboards).values({ ...this.values(input), tenantId: ctx.tenantId, ownerId: ctx.identityId }).returning({ id: dashboards.id });
      await this.saveShares(tx, ctx, d!.id, input);
      await this.log(tx, ctx, "dashboard.created", d!.id, { name: input.name, visibility: input.visibility });
      return (await this.find(tx, ctx, d!.id)).view;
    });
  }

  private async editable(tx: Tx, ctx: TenantCtx, id: string) {
    const found = await this.find(tx, ctx, id);
    if (!found.row || !found.view.canEdit) throw new ForbiddenException({ code: "dashboard_read_only" });
    return found;
  }

  update(ctx: TenantCtx, id: string, input: DashboardInput) {
    return this.tx(ctx, async (tx) => {
      await this.editable(tx, ctx, id);
      const current = await tx.select().from(dashboardShares).where(eq(dashboardShares.dashboardId, id));
      await this.checkSharing(tx, ctx, input, current);
      await tx.update(dashboards).set(this.values(input)).where(eq(dashboards.id, id));
      await this.saveShares(tx, ctx, id, input);
      await this.log(tx, ctx, "dashboard.updated", id, { name: input.name, visibility: input.visibility });
      return (await this.find(tx, ctx, id)).view;
    });
  }

  remove(ctx: TenantCtx, id: string) {
    return this.tx(ctx, async (tx) => {
      const { view } = await this.editable(tx, ctx, id);
      await tx.delete(dashboards).where(eq(dashboards.id, id));
      await this.log(tx, ctx, "dashboard.deleted", id, { name: view.name });
    });
  }

  /** A cópia nasce privada, de quem duplicou. Widgets que o papel não pode ver ficam de fora. */
  duplicate(ctx: TenantCtx, id: string, name: string) {
    return this.tx(ctx, async (tx) => {
      const { view } = await this.find(tx, ctx, id);
      const allowed = new Set(metricsFor(ctx.role).map((m) => m.key));
      const widgets = (view.widgets as { metric: string }[]).filter((w) => allowed.has(w.metric));
      const [d] = await tx.insert(dashboards).values({
        tenantId: ctx.tenantId, ownerId: ctx.identityId, name, description: view.description, widgets, filters: view.filters as Record<string, unknown>,
      }).returning({ id: dashboards.id });
      await this.log(tx, ctx, "dashboard.duplicated", d!.id, { from: id, name });
      return (await this.find(tx, ctx, d!.id)).view;
    });
  }

  /** Define para quais papéis este painel abre primeiro (só admin e gestor). */
  setDefault(ctx: TenantCtx, id: string, roles: Role[]) {
    return this.tx(ctx, async (tx) => {
      const found = await this.find(tx, ctx, id);
      if (!found.row) throw new ForbiddenException({ code: "dashboard_read_only" });
      await tx.delete(dashboardRoleDefaults).where(eq(dashboardRoleDefaults.dashboardId, id));
      if (roles.length) {
        await tx.delete(dashboardRoleDefaults).where(and(inArray(dashboardRoleDefaults.role, roles)));
        await tx.insert(dashboardRoleDefaults).values([...new Set(roles)].map((role) => ({ tenantId: ctx.tenantId, role, dashboardId: id })));
      }
      await this.log(tx, ctx, "dashboard.default_changed", id, { roles });
      return (await this.find(tx, ctx, id)).view;
    });
  }
}
