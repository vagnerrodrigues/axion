import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { and, asc, desc, eq, gt, ilike, inArray, isNotNull, lt, ne, notInArray, or, sql, type SQL } from "drizzle-orm";
import { changeApprovals, changes, clientOrgs, identities, problems, releases, type ChangeStatus, type Db, type Tx } from "@axion/db";
import { z } from "zod";
import { AuditService } from "../audit/audit.service.js";
import { notFound } from "../common/errors.js";
import { Ctx, STAFF, Tenant, type TenantCtx } from "../common/tenant.guard.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { InjectDb } from "../db/db.module.js";
import { decisionSchema, type Decision } from "./catalog.js";
import { ItsmBase, overallDecision } from "./itsm.base.js";

const FINAL: ChangeStatus[] = ["completed", "failed", "cancelled"];
/** Estados em que a mudança ocupa a janela (para conflito de agenda). */
const ON_CALENDAR: ChangeStatus[] = ["approved", "scheduled", "in_progress"];
const text = (max: number) => z.string().trim().max(max).nullable().optional();
const when = z.iso.datetime({ offset: true }).nullable().optional();

const changeFields = {
  title: z.string().trim().min(1).max(300),
  description: text(20_000),
  type: z.enum(["standard", "normal", "emergency"]),
  risk: z.enum(["low", "medium", "high"]),
  ownerId: z.uuid().nullable().optional(),
  clientOrgId: z.uuid().nullable().optional(),
  problemId: z.uuid().nullable().optional(),
  releaseId: z.uuid().nullable().optional(),
  plannedStart: when,
  plannedEnd: when,
  implementationPlan: text(20_000),
  rollbackPlan: text(20_000),
  testPlan: text(20_000),
};
const windowOk = (v: { plannedStart?: string | null; plannedEnd?: string | null }) => !v.plannedStart || !v.plannedEnd || v.plannedEnd > v.plannedStart;
export const createChangeSchema = z.object({ ...changeFields, type: changeFields.type.default("normal"), risk: changeFields.risk.default("medium") })
  .refine(windowOk, { message: "invalid_window", path: ["plannedEnd"] });
export const updateChangeSchema = z.object(changeFields).partial().refine(windowOk, { message: "invalid_window", path: ["plannedEnd"] });
export const transitionSchema = z.object({
  action: z.enum(["submit", "schedule", "start", "complete", "fail", "cancel"]),
  approverIds: z.array(z.uuid()).min(1).max(10).optional(),
  closureNotes: z.string().trim().min(3).max(10_000).optional(),
});
export const listChangesSchema = z.object({
  status: z.union([z.enum(["draft", "pending_approval", "approved", "rejected", "scheduled", "in_progress", "completed", "failed", "cancelled"]), z.literal("active")]).optional(),
  q: z.string().trim().max(200).optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
});
type CreateChange = z.infer<typeof createChangeSchema>;
type UpdateChange = z.infer<typeof updateChangeSchema>;
type Transition = z.infer<typeof transitionSchema>;
type ListChanges = z.infer<typeof listChangesSchema>;

const toDates = <T extends { plannedStart?: string | null; plannedEnd?: string | null }>(v: T) => ({
  ...v,
  ...(v.plannedStart !== undefined ? { plannedStart: v.plannedStart ? new Date(v.plannedStart) : null } : {}),
  ...(v.plannedEnd !== undefined ? { plannedEnd: v.plannedEnd ? new Date(v.plannedEnd) : null } : {}),
});

export const createReleaseSchema = z.object({
  name: z.string().trim().min(1).max(200),
  version: text(60),
  description: text(10_000),
  plannedDate: z.iso.date().nullable().optional(),
  ownerId: z.uuid().nullable().optional(),
});
export const updateReleaseSchema = createReleaseSchema.partial().extend({ status: z.enum(["planned", "in_progress", "released", "cancelled"]).optional() });
type CreateRelease = z.infer<typeof createReleaseSchema>;
type UpdateRelease = z.infer<typeof updateReleaseSchema>;

@Injectable()
export class ChangesService extends ItsmBase {
  constructor(@InjectDb() db: Db, audit: AuditService) { super(db, audit); }

  list(ctx: TenantCtx, f: ListChanges) {
    return this.tx(ctx, (tx) => {
      const where: SQL[] = [];
      if (f.status === "active") where.push(notInArray(changes.status, FINAL));
      else if (f.status) where.push(eq(changes.status, f.status));
      if (f.from) where.push(or(gt(changes.plannedEnd, new Date(f.from)), sql`${changes.plannedEnd} IS NULL`)!);
      if (f.to) where.push(lt(changes.plannedStart, new Date(f.to)));
      if (f.q) {
        const n = /^(?:chg-?|#)?(\d+)$/i.exec(f.q);
        where.push(n ? eq(changes.number, Number(n[1])) : ilike(changes.title, `%${f.q}%`));
      }
      return tx.select({
        id: changes.id, number: changes.number, title: changes.title, type: changes.type, risk: changes.risk, status: changes.status,
        plannedStart: changes.plannedStart, plannedEnd: changes.plannedEnd, ownerName: identities.name, clientName: clientOrgs.name,
        releaseId: changes.releaseId, updatedAt: changes.updatedAt,
      }).from(changes).leftJoin(identities, eq(identities.id, changes.ownerId)).leftJoin(clientOrgs, eq(clientOrgs.id, changes.clientOrgId))
        .where(and(...where)).orderBy(sql`${changes.plannedStart} ASC NULLS LAST`, desc(changes.createdAt)).limit(300);
    });
  }

  /** Outras mudanças na agenda com janela sobreposta (mesmo horário = risco de conflito). */
  private conflicts(tx: Tx, c: { id: string; plannedStart: Date | null; plannedEnd: Date | null }) {
    if (!c.plannedStart || !c.plannedEnd) return Promise.resolve([]);
    return tx.select({ id: changes.id, number: changes.number, title: changes.title, status: changes.status, plannedStart: changes.plannedStart, plannedEnd: changes.plannedEnd })
      .from(changes).where(and(ne(changes.id, c.id), inArray(changes.status, ON_CALENDAR), isNotNull(changes.plannedStart),
        lt(changes.plannedStart, c.plannedEnd), gt(changes.plannedEnd, c.plannedStart))).orderBy(asc(changes.plannedStart));
  }

  get(ctx: TenantCtx, id: string) {
    return this.tx(ctx, async (tx) => {
      const [c] = await tx.select().from(changes).where(eq(changes.id, id)).limit(1);
      if (!c) throw notFound("change");
      const approvals = await tx.select({ id: changeApprovals.id, approverId: changeApprovals.approverId, approverName: identities.name,
        status: changeApprovals.status, comment: changeApprovals.comment, decidedAt: changeApprovals.decidedAt })
        .from(changeApprovals).innerJoin(identities, eq(identities.id, changeApprovals.approverId)).where(eq(changeApprovals.changeId, id))
        .orderBy(asc(changeApprovals.createdAt));
      const [problem] = c.problemId ? await tx.select({ id: problems.id, number: problems.number, title: problems.title }).from(problems).where(eq(problems.id, c.problemId)) : [];
      const [release] = c.releaseId ? await tx.select({ id: releases.id, number: releases.number, name: releases.name }).from(releases).where(eq(releases.id, c.releaseId)) : [];
      const [client] = c.clientOrgId ? await tx.select({ id: clientOrgs.id, name: clientOrgs.name }).from(clientOrgs).where(eq(clientOrgs.id, c.clientOrgId)) : [];
      return { ...c, approvals, problem: problem ?? null, release: release ?? null, client: client ?? null, conflicts: await this.conflicts(tx, c) };
    });
  }

  create(ctx: TenantCtx, input: CreateChange) {
    return this.tx(ctx, async (tx) => {
      const [row] = await tx.insert(changes).values({ ...toDates(input), tenantId: ctx.tenantId, createdBy: ctx.identityId, ownerId: input.ownerId ?? ctx.identityId }).returning();
      await this.log(tx, ctx, "change.created", "change", row!.id, { number: row!.number, type: row!.type, risk: row!.risk });
      return row!;
    });
  }

  update(ctx: TenantCtx, id: string, input: UpdateChange) {
    return this.tx(ctx, async (tx) => {
      const [cur] = await tx.select().from(changes).where(eq(changes.id, id)).limit(1).for("update");
      if (!cur) throw notFound("change");
      // em aprovação ou encerrada, nada muda (aprovou-se o que estava escrito)
      if (cur.status === "pending_approval" || FINAL.includes(cur.status)) throw new ConflictException({ code: "change_locked" });
      // depois de aprovada, só janela, release e responsável; o conteúdo exige novo envio
      const content = ["title", "description", "type", "risk", "implementationPlan", "rollbackPlan", "testPlan"] as const;
      if (["approved", "scheduled", "in_progress"].includes(cur.status) && content.some((k) => input[k] !== undefined))
        throw new ConflictException({ code: "change_locked" });
      const patch = toDates(input);
      const start = patch.plannedStart === undefined ? cur.plannedStart : patch.plannedStart;
      const end = patch.plannedEnd === undefined ? cur.plannedEnd : patch.plannedEnd;
      if (start && end && end <= start) throw new BadRequestException({ code: "invalid_window" });
      const [row] = await tx.update(changes).set(patch).where(eq(changes.id, id)).returning();
      await this.log(tx, ctx, "change.updated", "change", id, { fields: Object.keys(input) });
      return row!;
    });
  }

  /** Ciclo da mudança: rascunho → aprovação → agendada → em execução → concluída/falhou (ou cancelada). */
  transition(ctx: TenantCtx, id: string, t: Transition) {
    return this.tx(ctx, async (tx) => {
      const [c] = await tx.select().from(changes).where(eq(changes.id, id)).limit(1).for("update");
      if (!c) throw notFound("change");
      const bad = () => new ConflictException({ code: "invalid_transition", from: c.status, action: t.action });
      const now = new Date();
      const patch: Partial<typeof changes.$inferInsert> = {};
      switch (t.action) {
        case "submit": {
          if (!["draft", "rejected"].includes(c.status)) throw bad();
          // risco médio/alto ou emergência: plano de implantação e de volta são obrigatórios
          if ((c.risk !== "low" || c.type === "emergency") && (!c.implementationPlan?.trim() || !c.rollbackPlan?.trim()))
            throw new BadRequestException({ code: "plans_required" });
          await tx.delete(changeApprovals).where(eq(changeApprovals.changeId, id));
          if (c.type === "standard") { patch.status = "approved"; break; } // padrão = pré-aprovada
          if (!t.approverIds?.length) throw new BadRequestException({ code: "approvers_required" });
          await tx.insert(changeApprovals).values([...new Set(t.approverIds)].map((approverId) => ({ tenantId: ctx.tenantId, changeId: id, approverId })));
          patch.status = "pending_approval";
          break;
        }
        case "schedule":
          if (c.status !== "approved") throw bad();
          if (!c.plannedStart || !c.plannedEnd) throw new BadRequestException({ code: "window_required" });
          patch.status = "scheduled";
          break;
        case "start":
          if (!["approved", "scheduled"].includes(c.status)) throw bad();
          patch.status = "in_progress"; patch.actualStart = now;
          break;
        case "complete":
        case "fail":
          if (c.status !== "in_progress") throw bad();
          if (!t.closureNotes) throw new BadRequestException({ code: "closure_notes_required" });
          patch.status = t.action === "complete" ? "completed" : "failed"; patch.actualEnd = now; patch.closureNotes = t.closureNotes;
          break;
        case "cancel":
          if (FINAL.includes(c.status) || c.status === "in_progress") throw bad();
          patch.status = "cancelled";
          break;
      }
      const [row] = await tx.update(changes).set(patch).where(eq(changes.id, id)).returning();
      await this.log(tx, ctx, `change.${t.action}`, "change", id, { from: c.status, to: row!.status, approvers: t.approverIds?.length ?? 0 });
      return row!;
    });
  }

  decide(ctx: TenantCtx, id: string, d: Decision) {
    return this.tx(ctx, async (tx) => {
      const [c] = await tx.select({ status: changes.status }).from(changes).where(eq(changes.id, id)).limit(1).for("update");
      if (!c) throw notFound("change");
      if (c.status !== "pending_approval") throw new ConflictException({ code: "not_pending" });
      const rows = await tx.select().from(changeApprovals).where(eq(changeApprovals.changeId, id));
      const mine = rows.find((r) => r.approverId === ctx.identityId && r.status === "pending");
      if (!mine) throw rows.some((r) => r.approverId === ctx.identityId) ? new ConflictException({ code: "already_decided" }) : new ForbiddenException({ code: "not_approver" });
      await tx.update(changeApprovals).set({ status: d.decision, comment: d.comment ?? null, decidedAt: new Date() }).where(eq(changeApprovals.id, mine.id));
      const overall = overallDecision(rows.map((r) => (r.id === mine.id ? d.decision : r.status)));
      if (overall !== "pending") await tx.update(changes).set({ status: overall }).where(eq(changes.id, id));
      await this.log(tx, ctx, `change.approval_${d.decision}`, "change", id, { comment: d.comment ?? null, overall });
      return { id, status: overall === "pending" ? "pending_approval" : overall };
    });
  }

  // ---- Releases ----
  releases(ctx: TenantCtx) {
    return this.tx(ctx, (tx) => tx.select({
      id: releases.id, number: releases.number, name: releases.name, version: releases.version, status: releases.status,
      plannedDate: releases.plannedDate, releasedAt: releases.releasedAt, ownerName: identities.name,
      changesTotal: sql<number>`(SELECT count(*)::int FROM changes c WHERE c.tenant_id = releases.tenant_id AND c.release_id = releases.id)`,
      changesDone: sql<number>`(SELECT count(*)::int FROM changes c WHERE c.tenant_id = releases.tenant_id AND c.release_id = releases.id AND c.status IN ('completed', 'failed', 'cancelled'))`,
    }).from(releases).leftJoin(identities, eq(identities.id, releases.ownerId))
      .orderBy(sql`${releases.plannedDate} DESC NULLS FIRST`, desc(releases.createdAt)).limit(200));
  }

  release(ctx: TenantCtx, id: string) {
    return this.tx(ctx, async (tx) => {
      const [r] = await tx.select().from(releases).where(eq(releases.id, id)).limit(1);
      if (!r) throw notFound("release");
      const items = await tx.select({ id: changes.id, number: changes.number, title: changes.title, status: changes.status, risk: changes.risk, plannedStart: changes.plannedStart })
        .from(changes).where(eq(changes.releaseId, id)).orderBy(sql`${changes.plannedStart} ASC NULLS LAST`);
      return { ...r, changes: items };
    });
  }

  createRelease(ctx: TenantCtx, input: CreateRelease) {
    return this.tx(ctx, async (tx) => {
      const [row] = await tx.insert(releases).values({ ...input, tenantId: ctx.tenantId, ownerId: input.ownerId ?? ctx.identityId }).returning();
      await this.log(tx, ctx, "release.created", "release", row!.id, { number: row!.number, name: row!.name });
      return row!;
    });
  }

  updateRelease(ctx: TenantCtx, id: string, input: UpdateRelease) {
    return this.tx(ctx, async (tx) => {
      const [cur] = await tx.select().from(releases).where(eq(releases.id, id)).limit(1).for("update");
      if (!cur) throw notFound("release");
      const patch: Partial<typeof releases.$inferInsert> = { ...input };
      if (input.status === "released" && cur.status !== "released") {
        // só publica quando todas as mudanças do pacote terminaram
        const [open] = await tx.select({ n: sql<number>`count(*)::int` }).from(changes).where(and(eq(changes.releaseId, id), notInArray(changes.status, FINAL)));
        if (open && open.n > 0) throw new ConflictException({ code: "changes_pending", count: open.n });
        patch.releasedAt = new Date();
      } else if (input.status && input.status !== "released") patch.releasedAt = null;
      const [row] = await tx.update(releases).set(patch).where(eq(releases.id, id)).returning();
      await this.log(tx, ctx, "release.updated", "release", id, { fields: Object.keys(input), status: input.status });
      return row!;
    });
  }
}

const uuid = new ParseUUIDPipe({ version: undefined });

@Controller("changes")
@Tenant(...STAFF)
export class ChangesController {
  constructor(private readonly svc: ChangesService) {}

  @Get() list(@Ctx() c: TenantCtx, @Query(new ZodPipe(listChangesSchema)) q: ListChanges) { return this.svc.list(c, q); }
  @Post() create(@Ctx() c: TenantCtx, @Body(new ZodPipe(createChangeSchema)) b: CreateChange) { return this.svc.create(c, b); }
  @Get(":id") get(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.get(c, id); }
  @Patch(":id") update(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(updateChangeSchema)) b: UpdateChange) { return this.svc.update(c, id, b); }
  @Post(":id/transition") @HttpCode(200)
  transition(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(transitionSchema)) b: Transition) { return this.svc.transition(c, id, b); }
  @Post(":id/decision") @HttpCode(200)
  decide(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(decisionSchema)) b: Decision) { return this.svc.decide(c, id, b); }
}

@Controller("releases")
@Tenant(...STAFF)
export class ReleasesController {
  constructor(private readonly svc: ChangesService) {}

  @Get() list(@Ctx() c: TenantCtx) { return this.svc.releases(c); }
  @Post() create(@Ctx() c: TenantCtx, @Body(new ZodPipe(createReleaseSchema)) b: CreateRelease) { return this.svc.createRelease(c, b); }
  @Get(":id") get(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.release(c, id); }
  @Patch(":id") update(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(updateReleaseSchema)) b: UpdateRelease) { return this.svc.updateRelease(c, id, b); }
}
