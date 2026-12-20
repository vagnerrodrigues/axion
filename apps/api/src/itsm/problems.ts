import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { and, desc, eq, ilike, notInArray, or, sql, type SQL } from "drizzle-orm";
import { changes, identities, problemTickets, problems, tickets, type Db } from "@axion/db";
import { z } from "zod";
import { AuditService } from "../audit/audit.service.js";
import { notFound } from "../common/errors.js";
import { Ctx, STAFF, Tenant, type TenantCtx } from "../common/tenant.guard.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { InjectDb } from "../db/db.module.js";
import { PRIORITIES } from "../desk/tickets.schemas.js";
import { ItsmBase } from "./itsm.base.js";

export const PROBLEM_STATUSES = ["open", "investigating", "known_error", "resolved", "closed"] as const;
const text = (max: number) => z.string().trim().max(max).nullable().optional();

export const createProblemSchema = z.object({
  title: z.string().trim().min(1).max(300),
  description: text(20_000),
  priority: z.enum(PRIORITIES).optional(),
  ownerId: z.uuid().nullable().optional(),
  ticketIds: z.array(z.uuid()).max(50).optional(),
});
export const updateProblemSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  description: text(20_000),
  status: z.enum(PROBLEM_STATUSES).optional(),
  priority: z.enum(PRIORITIES).optional(),
  ownerId: z.uuid().nullable().optional(),
  rootCause: text(20_000),
  workaround: text(20_000),
});
export const listProblemsSchema = z.object({
  status: z.union([z.enum(PROBLEM_STATUSES), z.literal("active")]).optional(),
  q: z.string().trim().max(200).optional(),
});
export const linkSchema = z.union([z.object({ ticketId: z.uuid() }), z.object({ ticketNumber: z.number().int().positive() })]);
type CreateProblem = z.infer<typeof createProblemSchema>;
type UpdateProblem = z.infer<typeof updateProblemSchema>;
type ListProblems = z.infer<typeof listProblemsSchema>;
type Link = z.infer<typeof linkSchema>;

@Injectable()
export class ProblemsService extends ItsmBase {
  constructor(@InjectDb() db: Db, audit: AuditService) { super(db, audit); }

  list(ctx: TenantCtx, f: ListProblems) {
    return this.tx(ctx, (tx) => {
      const where: SQL[] = [];
      if (f.status === "active") where.push(notInArray(problems.status, ["resolved", "closed"]));
      else if (f.status) where.push(eq(problems.status, f.status));
      if (f.q) {
        const n = /^(?:prb-?|#)?(\d+)$/i.exec(f.q);
        where.push(n ? eq(problems.number, Number(n[1])) : or(ilike(problems.title, `%${f.q}%`), ilike(problems.description, `%${f.q}%`))!);
      }
      return tx.select({
        id: problems.id, number: problems.number, title: problems.title, status: problems.status, priority: problems.priority,
        ownerId: problems.ownerId, ownerName: identities.name, createdAt: problems.createdAt, updatedAt: problems.updatedAt,
        incidents: sql<number>`(SELECT count(*)::int FROM problem_tickets pt WHERE pt.tenant_id = problems.tenant_id AND pt.problem_id = problems.id)`,
      }).from(problems).leftJoin(identities, eq(identities.id, problems.ownerId))
        .where(and(...where)).orderBy(desc(problems.createdAt)).limit(200);
    });
  }

  get(ctx: TenantCtx, id: string) {
    return this.tx(ctx, async (tx) => {
      const [p] = await tx.select().from(problems).where(eq(problems.id, id)).limit(1);
      if (!p) throw notFound("problem");
      const incidents = await tx.select({ id: tickets.id, number: tickets.number, subject: tickets.subject, status: tickets.status, priority: tickets.priority, createdAt: tickets.createdAt })
        .from(problemTickets).innerJoin(tickets, eq(tickets.id, problemTickets.ticketId)).where(eq(problemTickets.problemId, id)).orderBy(desc(tickets.createdAt));
      const relatedChanges = await tx.select({ id: changes.id, number: changes.number, title: changes.title, status: changes.status })
        .from(changes).where(eq(changes.problemId, id)).orderBy(desc(changes.createdAt));
      return { ...p, incidents, changes: relatedChanges };
    });
  }

  create(ctx: TenantCtx, input: CreateProblem) {
    return this.tx(ctx, async (tx) => {
      const { ticketIds, ...data } = input;
      const [row] = await tx.insert(problems).values({ ...data, tenantId: ctx.tenantId, createdBy: ctx.identityId }).returning();
      if (ticketIds?.length)
        await tx.insert(problemTickets).values(ticketIds.map((ticketId) => ({ tenantId: ctx.tenantId, problemId: row!.id, ticketId, linkedBy: ctx.identityId })));
      await this.log(tx, ctx, "problem.created", "problem", row!.id, { number: row!.number, incidents: ticketIds?.length ?? 0 });
      return row!;
    });
  }

  update(ctx: TenantCtx, id: string, input: UpdateProblem) {
    return this.tx(ctx, async (tx) => {
      const [cur] = await tx.select().from(problems).where(eq(problems.id, id)).limit(1).for("update");
      if (!cur) throw notFound("problem");
      const workaround = input.workaround === undefined ? cur.workaround : input.workaround;
      // erro conhecido sem contorno não serve à central: o banco também recusa
      if ((input.status ?? cur.status) === "known_error" && !workaround?.trim()) throw new BadRequestException({ code: "workaround_required" });
      const patch: Partial<typeof problems.$inferInsert> = { ...input };
      if (input.status && input.status !== cur.status) {
        if (["resolved", "closed"].includes(input.status)) patch.resolvedAt = cur.resolvedAt ?? new Date();
        else patch.resolvedAt = null;
        if (input.status === "resolved" && !(input.rootCause ?? cur.rootCause)?.trim()) throw new BadRequestException({ code: "root_cause_required" });
      }
      const [row] = await tx.update(problems).set(patch).where(eq(problems.id, id)).returning();
      await this.log(tx, ctx, "problem.updated", "problem", id, {
        fields: Object.keys(input), ...(input.status && input.status !== cur.status ? { status: { from: cur.status, to: input.status } } : {}),
      });
      return row!;
    });
  }

  link(ctx: TenantCtx, id: string, input: Link) {
    return this.tx(ctx, async (tx) => {
      const [p] = await tx.select({ id: problems.id }).from(problems).where(eq(problems.id, id)).limit(1);
      if (!p) throw notFound("problem");
      const [t] = await tx.select({ id: tickets.id }).from(tickets)
        .where("ticketId" in input ? eq(tickets.id, input.ticketId) : eq(tickets.number, input.ticketNumber)).limit(1);
      if (!t) throw notFound("ticket");
      await tx.insert(problemTickets).values({ tenantId: ctx.tenantId, problemId: id, ticketId: t.id, linkedBy: ctx.identityId }).onConflictDoNothing();
      await this.log(tx, ctx, "problem.ticket_linked", "problem", id, { ticketId: t.id });
      return { problemId: id, ticketId: t.id };
    });
  }

  unlink(ctx: TenantCtx, id: string, ticketId: string) {
    return this.tx(ctx, async (tx) => {
      const r = await tx.delete(problemTickets).where(and(eq(problemTickets.problemId, id), eq(problemTickets.ticketId, ticketId))).returning();
      if (!r.length) throw notFound("link");
      await this.log(tx, ctx, "problem.ticket_unlinked", "problem", id, { ticketId });
    });
  }
}

const uuid = new ParseUUIDPipe({ version: undefined });

@Controller("problems")
@Tenant(...STAFF)
export class ProblemsController {
  constructor(private readonly svc: ProblemsService) {}

  @Get() list(@Ctx() c: TenantCtx, @Query(new ZodPipe(listProblemsSchema)) q: ListProblems) { return this.svc.list(c, q); }
  @Post() create(@Ctx() c: TenantCtx, @Body(new ZodPipe(createProblemSchema)) b: CreateProblem) { return this.svc.create(c, b); }
  @Get(":id") get(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.get(c, id); }
  @Patch(":id") update(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(updateProblemSchema)) b: UpdateProblem) { return this.svc.update(c, id, b); }
  @Post(":id/tickets") link(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(linkSchema)) b: Link) { return this.svc.link(c, id, b); }
  @Delete(":id/tickets/:ticketId") @HttpCode(204)
  unlink(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Param("ticketId", uuid) ticketId: string) { return this.svc.unlink(c, id, ticketId); }
}
