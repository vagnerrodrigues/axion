import { BadRequestException, ConflictException, ForbiddenException, Injectable } from "@nestjs/common";
import { and, asc, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import {
  identities, invitations, memberships, serviceCategories, sessions, teamMembers, teams, tenants, ticketTypes, withContext, type Db, type Tx,
} from "@axion/db";
import { AuditService } from "../audit/audit.service.js";
import { hashToken, newSessionToken } from "../auth/tokens.js";
import { queueInvitation } from "../mail/queue.js";
import { mapDbError, notFound } from "../common/errors.js";
import type { TenantCtx } from "../common/tenant.guard.js";
import { assertPlacement } from "../desk/classification.js";
import { InjectDb } from "../db/db.module.js";
import { tenantLimits } from "../platform/modules.js";
import type { CategoryInput, Invite, TeamInput, TenantInput, TicketTypeInput, UpdateMember } from "./team.schemas.js";

const INVITE_TTL_MS = 7 * 24 * 3_600_000;

/** Limite de usuários do plano: membros ativos (+ convites abertos, ao convidar) não passam de max_users. */
/** Assentos contam só a equipe: solicitantes (clientes no portal) não consomem o limite de usuários do plano. */
export async function assertSeat(tx: Tx, tenantId: string, countInvites: boolean) {
  const { maxUsers } = await tenantLimits(tx, tenantId);
  if (maxUsers == null) return;
  const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(memberships)
    .where(and(eq(memberships.tenantId, tenantId), isNull(memberships.deactivatedAt), ne(memberships.role, "requester"))) as [{ n: number }];
  let used = n;
  if (countInvites) {
    const [{ i }] = await tx.select({ i: sql<number>`count(*)::int` }).from(invitations)
      .where(and(eq(invitations.tenantId, tenantId), isNull(invitations.acceptedAt), isNull(invitations.revokedAt), sql`${invitations.expiresAt} > now()`,
        ne(invitations.role, "requester"))) as [{ i: number }];
    used += i;
  }
  if (used >= maxUsers) throw new ConflictException({ code: "user_limit", limit: maxUsers });
}

@Injectable()
export class TeamService {
  constructor(@InjectDb() private readonly db: Db, private readonly audit: AuditService) {}

  private tx<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>) {
    return withContext(this.db, { tenantId: ctx.tenantId, identityId: ctx.identityId }, fn).catch(mapDbError);
  }
  private log(tx: Tx, ctx: TenantCtx, action: string, targetType: string, targetId: string, metadata?: Record<string, unknown>) {
    return this.audit.record(tx, { tenantId: ctx.tenantId, actorType: "user", actorId: ctx.identityId, action, targetType, targetId, metadata, ip: ctx.ip });
  }

  // ---- Organização ----
  getTenant(ctx: TenantCtx) {
    return this.tx(ctx, async (tx) => {
      const [t] = await tx.select().from(tenants).where(eq(tenants.id, ctx.tenantId)).limit(1);
      return t;
    });
  }
  updateTenant(ctx: TenantCtx, input: TenantInput) {
    return this.tx(ctx, async (tx) => {
      const [prev] = await tx.select().from(tenants).where(eq(tenants.id, ctx.tenantId)).limit(1);
      const [t] = await tx.update(tenants).set(input).where(eq(tenants.id, ctx.tenantId)).returning();
      const before = Object.fromEntries(Object.keys(input).map((k) => [k, (prev as Record<string, unknown> | undefined)?.[k] ?? null]));
      await this.log(tx, ctx, "tenant.updated", "tenant", ctx.tenantId, { changes: input, before });
      return t;
    });
  }

  // ---- Membros ----
  members(ctx: TenantCtx) {
    return this.tx(ctx, (tx) =>
      tx.select({
        identityId: memberships.identityId, role: memberships.role, deactivatedAt: memberships.deactivatedAt, createdAt: memberships.createdAt,
        name: identities.name, email: identities.email, mfa: sql<boolean>`${identities.mfaEnabledAt} IS NOT NULL`,
      }).from(memberships).innerJoin(identities, eq(identities.id, memberships.identityId))
        .where(eq(memberships.tenantId, ctx.tenantId)).orderBy(asc(identities.name)));
  }

  updateMember(ctx: TenantCtx, identityId: string, input: UpdateMember) {
    return this.tx(ctx, async (tx) => {
      const [m] = await tx.select().from(memberships)
        .where(and(eq(memberships.tenantId, ctx.tenantId), eq(memberships.identityId, identityId))).limit(1).for("update");
      if (!m) throw notFound("member");
      // Só admin mexe em admin ou promove a admin.
      if ((m.role === "admin" || input.role === "admin") && ctx.role !== "admin") throw new ForbiddenException({ code: "forbidden_role" });
      const losesAdmin = m.role === "admin" && !m.deactivatedAt && ((input.role && input.role !== "admin") || input.active === false);
      if (losesAdmin) {
        const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(memberships)
          .where(and(eq(memberships.tenantId, ctx.tenantId), eq(memberships.role, "admin"), isNull(memberships.deactivatedAt),
            ne(memberships.identityId, identityId))) as [{ n: number }];
        if (n === 0) throw new ConflictException({ code: "last_admin" });
      }
      const patch: Record<string, unknown> = {};
      if (input.role) patch.role = input.role;
      if (input.active === false && !m.deactivatedAt) patch.deactivatedAt = new Date();
      if (input.active === true) patch.deactivatedAt = null;
      if (!Object.keys(patch).length) return m;
      // Ocupa assento quem volta a ficar ativo na equipe ou deixa de ser solicitante.
      const staffAfter = (input.role ?? m.role) !== "requester";
      const reactivated = input.active === true && !!m.deactivatedAt;
      const promoted = m.role === "requester" && staffAfter && !m.deactivatedAt;
      if (staffAfter && (reactivated || promoted)) await assertSeat(tx, ctx.tenantId, false);
      const [row] = await tx.update(memberships).set(patch)
        .where(and(eq(memberships.tenantId, ctx.tenantId), eq(memberships.identityId, identityId))).returning();
      await this.log(tx, ctx, "team.member_updated", "identity", identityId, { from: { role: m.role, active: !m.deactivatedAt }, to: input });
      return row;
    }).then(async (row) => {
      // Desativado: encerra as sessões dessa pessoa nesta organização.
      if (input.active === false) {
        await this.db.update(sessions).set({ revokedAt: new Date() })
          .where(and(eq(sessions.identityId, identityId), eq(sessions.tenantId, ctx.tenantId), isNull(sessions.revokedAt)));
      }
      return row;
    });
  }

  // ---- Convites ----
  invitations(ctx: TenantCtx) {
    return this.tx(ctx, (tx) =>
      tx.select({ id: invitations.id, email: invitations.email, role: invitations.role, contactId: invitations.contactId, expiresAt: invitations.expiresAt,
        acceptedAt: invitations.acceptedAt, revokedAt: invitations.revokedAt, createdAt: invitations.createdAt })
        .from(invitations).where(and(isNull(invitations.acceptedAt), isNull(invitations.revokedAt)))
        .orderBy(desc(invitations.createdAt)).limit(200));
  }

  /** Cria o convite e devolve o token uma única vez (só o hash fica no banco). */
  invite(ctx: TenantCtx, input: Invite) {
    if (input.role === "admin" && ctx.role !== "admin") throw new ForbiddenException({ code: "forbidden_role" });
    return this.tx(ctx, async (tx) => {
      const [member] = await tx.select({ id: memberships.identityId }).from(memberships)
        .innerJoin(identities, eq(identities.id, memberships.identityId))
        .where(and(eq(memberships.tenantId, ctx.tenantId), eq(identities.email, input.email), isNull(memberships.deactivatedAt))).limit(1);
      if (member) throw new ConflictException({ code: "already_member" });
      if (input.role !== "requester") await assertSeat(tx, ctx.tenantId, true);
      const token = newSessionToken();
      const [inv] = await tx.insert(invitations).values({
        tenantId: ctx.tenantId, email: input.email, role: input.role, tokenHash: hashToken(token),
        invitedBy: ctx.identityId, expiresAt: new Date(Date.now() + INVITE_TTL_MS),
      }).returning({ id: invitations.id, email: invitations.email, role: invitations.role, expiresAt: invitations.expiresAt });
      await this.log(tx, ctx, "team.invited", "invitation", inv!.id, { email: input.email, role: input.role });
      const emailed = await queueInvitation(tx, { tenantId: ctx.tenantId, invitationId: inv!.id, email: input.email, role: input.role, token, expiresAt: inv!.expiresAt });
      return { ...inv!, token, emailed };
    });
  }

  revokeInvitation(ctx: TenantCtx, id: string) {
    return this.tx(ctx, async (tx) => {
      const [row] = await tx.update(invitations).set({ revokedAt: new Date() })
        .where(and(eq(invitations.id, id), isNull(invitations.acceptedAt), isNull(invitations.revokedAt))).returning({ id: invitations.id });
      if (!row) throw notFound("invitation");
      await this.log(tx, ctx, "team.invitation_revoked", "invitation", id);
    });
  }

  // ---- Times (filas) ----
  teams(ctx: TenantCtx) {
    return this.tx(ctx, async (tx) => {
      const rows = await tx.select().from(teams).orderBy(asc(teams.name));
      const mem = await tx.select().from(teamMembers);
      return rows.map((t) => ({
        ...t,
        members: mem.filter((m) => m.teamId === t.id).map((m) => ({ identityId: m.identityId, isLead: m.isLead })),
      }));
    });
  }

  private async setTeamMembers(tx: Tx, ctx: TenantCtx, teamId: string, input: TeamInput) {
    if (!input.memberIds) return;
    const leads = new Set(input.leadIds ?? []);
    await tx.delete(teamMembers).where(eq(teamMembers.teamId, teamId));
    const ids = [...new Set(input.memberIds)];
    if (ids.length) {
      await tx.insert(teamMembers).values(ids.map((identityId) => ({ tenantId: ctx.tenantId, teamId, identityId, isLead: leads.has(identityId) })));
    }
  }

  createTeam(ctx: TenantCtx, input: TeamInput) {
    return this.tx(ctx, async (tx) => {
      const [t] = await tx.insert(teams).values({ tenantId: ctx.tenantId, name: input.name, description: input.description ?? null }).returning();
      await this.setTeamMembers(tx, ctx, t!.id, input);
      await this.log(tx, ctx, "team.created", "team", t!.id, { name: input.name });
      return t;
    });
  }

  updateTeam(ctx: TenantCtx, id: string, input: TeamInput) {
    return this.tx(ctx, async (tx) => {
      const [t] = await tx.update(teams).set({ name: input.name, description: input.description ?? null }).where(eq(teams.id, id)).returning();
      if (!t) throw notFound("team");
      await this.setTeamMembers(tx, ctx, id, input);
      await this.log(tx, ctx, "team.updated", "team", id, { name: input.name, members: input.memberIds?.length });
      return t;
    });
  }

  // ---- Tipos de chamado (ADR-033) ----
  ticketTypes(ctx: TenantCtx) {
    return this.tx(ctx, async (tx) => {
      const rows = await tx.select().from(ticketTypes).orderBy(asc(ticketTypes.sortOrder), asc(ticketTypes.name));
      return rows.map((r) => ({ ...r, active: r.status === "active" }));
    });
  }

  createTicketType(ctx: TenantCtx, input: TicketTypeInput) {
    return this.tx(ctx, async (tx) => {
      const [r] = await tx.insert(ticketTypes).values({
        tenantId: ctx.tenantId, name: input.name, description: input.description || null, baseType: input.baseType, portal: input.portal,
        status: input.active ? "active" : "inactive", sortOrder: sql`(SELECT coalesce(max(sort_order), 0) + 1 FROM ticket_types)`,
      }).returning();
      await this.log(tx, ctx, "ticket_type.created", "ticket_type", r!.id, { name: input.name, baseType: input.baseType });
      return r;
    });
  }

  /** Mudar o comportamento vale daqui para a frente: chamado já aberto fica como está. */
  updateTicketType(ctx: TenantCtx, id: string, input: TicketTypeInput) {
    return this.tx(ctx, async (tx) => {
      const [r] = await tx.update(ticketTypes).set({
        name: input.name, description: input.description || null, baseType: input.baseType, portal: input.portal, status: input.active ? "active" : "inactive",
      }).where(eq(ticketTypes.id, id)).returning();
      if (!r) throw notFound("ticket_type");
      await this.log(tx, ctx, "ticket_type.updated", "ticket_type", id, { name: input.name, baseType: input.baseType, active: input.active });
      return r;
    });
  }

  // ---- Categorias, serviços e itens ----
  categories(ctx: TenantCtx) {
    return this.tx(ctx, async (tx) => {
      const rows = await tx.select().from(serviceCategories).orderBy(asc(serviceCategories.sortOrder), asc(serviceCategories.name));
      return rows.map((c) => ({ ...c, active: c.status === "active" }));
    });
  }

  createCategory(ctx: TenantCtx, input: CategoryInput) {
    return this.tx(ctx, async (tx) => {
      await assertPlacement(tx, null, input.parentId);
      const [c] = await tx.insert(serviceCategories).values({
        tenantId: ctx.tenantId, name: input.name, description: input.description ?? null, parentId: input.parentId ?? null,
        defaultTeamId: input.defaultTeamId ?? null, defaultPriority: input.defaultPriority ?? null,
        status: input.active === false ? "inactive" : "active",
      }).returning();
      await this.log(tx, ctx, "category.created", "category", c!.id, { name: input.name });
      return c;
    });
  }

  updateCategory(ctx: TenantCtx, id: string, input: CategoryInput) {
    if (input.parentId === id) throw new BadRequestException({ code: "validation_failed" });
    return this.tx(ctx, async (tx) => {
      await assertPlacement(tx, id, input.parentId);
      const [c] = await tx.update(serviceCategories).set({
        name: input.name, description: input.description ?? null, parentId: input.parentId ?? null,
        defaultTeamId: input.defaultTeamId ?? null, defaultPriority: input.defaultPriority ?? null,
        ...(input.active === undefined ? {} : { status: input.active ? "active" as const : "inactive" as const }),
      }).where(eq(serviceCategories.id, id)).returning();
      if (!c) throw notFound("category");
      await this.log(tx, ctx, "category.updated", "category", id, { name: input.name });
      return c;
    });
  }

  /** Lista enxuta de pessoas ativas, para seletores (responsável, membros de time). */
  people(ctx: TenantCtx, ids?: string[]) {
    return this.tx(ctx, (tx) =>
      tx.select({ identityId: memberships.identityId, name: identities.name, role: memberships.role })
        .from(memberships).innerJoin(identities, eq(identities.id, memberships.identityId))
        .where(and(eq(memberships.tenantId, ctx.tenantId), isNull(memberships.deactivatedAt),
          ids?.length ? inArray(memberships.identityId, ids) : undefined))
        .orderBy(asc(identities.name)));
  }
}
