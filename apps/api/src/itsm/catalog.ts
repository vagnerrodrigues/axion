import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import {
  catalogItems, changeApprovals, changes, identities, memberships, ticketApprovals, tickets, type CatalogField, type Db,
} from "@axion/db";
import { z } from "zod";
import { AuditService } from "../audit/audit.service.js";
import { notFound } from "../common/errors.js";
import { Ctx, MANAGERS, Roles, STAFF, Tenant, type TenantCtx } from "../common/tenant.guard.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { InjectDb } from "../db/db.module.js";
import { TicketsService } from "../desk/tickets.service.js";
import { PRIORITIES } from "../desk/tickets.schemas.js";
import { ItsmBase, overallDecision } from "./itsm.base.js";

const FIELD_TYPES = ["text", "textarea", "number", "date", "select", "checkbox"] as const;
const fieldSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  label: z.string().trim().min(1).max(120),
  type: z.enum(FIELD_TYPES),
  required: z.boolean().optional(),
  options: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
}).refine((f) => f.type !== "select" || (f.options?.length ?? 0) > 0, { message: "options_required", path: ["options"] });

const fieldsSchema = z.array(fieldSchema).max(30)
  .refine((fs) => new Set(fs.map((f) => f.key)).size === fs.length, { message: "duplicate_key" });

export const catalogItemSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(5000).nullable().optional(),
  categoryId: z.uuid().nullable().optional(),
  defaultPriority: z.enum(PRIORITIES).optional(),
  defaultTeamId: z.uuid().nullable().optional(),
  fields: fieldsSchema.optional(),
  requiresApproval: z.boolean().optional(),
  approverId: z.uuid().nullable().optional(),
  status: z.enum(["active", "inactive"]).optional(),
  sortOrder: z.number().int().min(0).max(10_000).optional(),
});
const createItemSchema = catalogItemSchema.refine((v) => !v.requiresApproval || !!v.approverId, { message: "approver_required", path: ["approverId"] });
type ItemInput = z.infer<typeof catalogItemSchema>;

export const requestSchema = z.object({
  answers: z.record(z.string(), z.unknown()).default({}),
  details: z.string().trim().max(10_000).optional(),
  contactId: z.uuid().optional(),
  clientOrgId: z.uuid().optional(),
  contractId: z.uuid().optional(),
  priority: z.enum(PRIORITIES).optional(),
});
type RequestInput = z.infer<typeof requestSchema>;

export const decisionSchema = z.object({
  decision: z.enum(["approved", "rejected"]),
  comment: z.string().trim().max(2000).optional(),
}).refine((d) => d.decision === "approved" || (d.comment?.length ?? 0) >= 3, { message: "comment_required", path: ["comment"] });
export type Decision = z.infer<typeof decisionSchema>;

/** Confere as respostas contra o formulário do item; devolve só as chaves conhecidas, já normalizadas. */
export function validateAnswers(fields: CatalogField[], answers: Record<string, unknown>) {
  const out: Record<string, string | number | boolean> = {};
  const errors: { key: string; code: string }[] = [];
  for (const f of fields) {
    const v = answers[f.key];
    const empty = v === undefined || v === null || v === "" || (f.type === "checkbox" && v === false);
    if (empty) {
      if (f.required) errors.push({ key: f.key, code: "required" });
      if (f.type === "checkbox" && v === false) out[f.key] = false;
      continue;
    }
    switch (f.type) {
      case "number": {
        const n = typeof v === "number" ? v : Number(v);
        if (!Number.isFinite(n)) errors.push({ key: f.key, code: "invalid_number" }); else out[f.key] = n;
        break;
      }
      case "date":
        if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) errors.push({ key: f.key, code: "invalid_date" });
        else out[f.key] = v;
        break;
      case "select":
        if (typeof v !== "string" || !f.options?.includes(v)) errors.push({ key: f.key, code: "invalid_option" }); else out[f.key] = v;
        break;
      case "checkbox":
        if (typeof v !== "boolean") errors.push({ key: f.key, code: "invalid_boolean" }); else out[f.key] = v;
        break;
      default: {
        const max = f.type === "textarea" ? 10_000 : 2000;
        if (typeof v !== "string" || v.length > max) errors.push({ key: f.key, code: "invalid_text" }); else out[f.key] = v.trim();
      }
    }
  }
  return { answers: out, errors };
}

@Injectable()
export class CatalogService extends ItsmBase {
  constructor(@InjectDb() db: Db, audit: AuditService, private readonly tickets: TicketsService) { super(db, audit); }

  list(ctx: TenantCtx, all: boolean) {
    return this.tx(ctx, (tx) => tx.select({
      id: catalogItems.id, name: catalogItems.name, description: catalogItems.description, categoryId: catalogItems.categoryId,
      defaultPriority: catalogItems.defaultPriority, defaultTeamId: catalogItems.defaultTeamId, fields: catalogItems.fields,
      requiresApproval: catalogItems.requiresApproval, approverId: catalogItems.approverId, approverName: identities.name,
      status: catalogItems.status, sortOrder: catalogItems.sortOrder,
    }).from(catalogItems).leftJoin(identities, eq(identities.id, catalogItems.approverId))
      .where(all ? undefined : eq(catalogItems.status, "active"))
      .orderBy(asc(catalogItems.sortOrder), asc(catalogItems.name)));
  }

  create(ctx: TenantCtx, input: ItemInput) {
    return this.tx(ctx, async (tx) => {
      const [row] = await tx.insert(catalogItems).values({ ...input, tenantId: ctx.tenantId }).returning();
      await this.log(tx, ctx, "catalog_item.created", "catalog_item", row!.id, { name: row!.name });
      return row!;
    });
  }

  update(ctx: TenantCtx, id: string, input: ItemInput) {
    return this.tx(ctx, async (tx) => {
      const [cur] = await tx.select().from(catalogItems).where(eq(catalogItems.id, id)).limit(1);
      if (!cur) throw notFound("catalog_item");
      const requires = input.requiresApproval ?? cur.requiresApproval;
      const approver = input.approverId === undefined ? cur.approverId : input.approverId;
      if (requires && !approver) throw new BadRequestException({ code: "approver_required" });
      const [row] = await tx.update(catalogItems).set(input).where(eq(catalogItems.id, id)).returning();
      await this.log(tx, ctx, "catalog_item.updated", "catalog_item", id, { fields: Object.keys(input) });
      return row!;
    });
  }

  /** Requisição pelo catálogo: chamado do tipo service_request com as respostas e, se o item pedir, aprovação. */
  request(ctx: TenantCtx, id: string, input: RequestInput, extra: { requesterIdentityId?: string } = {}) {
    return this.tx(ctx, async (tx) => {
      const [item] = await tx.select().from(catalogItems).where(and(eq(catalogItems.id, id), eq(catalogItems.status, "active"))).limit(1);
      if (!item) throw notFound("catalog_item");
      const { answers, errors } = validateAnswers(item.fields, input.answers);
      if (errors.length) throw new BadRequestException({ code: "invalid_answers", errors });
      const ticket = await this.tickets.createInTx(tx, ctx, {
        subject: item.name, description: input.details, type: "service_request", priority: input.priority ?? item.defaultPriority,
        channel: "portal", categoryId: item.categoryId ?? undefined, teamId: item.defaultTeamId ?? undefined,
        contactId: input.contactId, clientOrgId: input.clientOrgId, contractId: input.contractId,
      }, {
        catalogItemId: item.id, customFields: { catalog: { itemId: item.id, name: item.name }, answers },
        approvalStatus: item.requiresApproval ? "pending" : "none", ...extra,
      });
      if (item.requiresApproval && item.approverId) {
        await tx.insert(ticketApprovals).values({ tenantId: ctx.tenantId, ticketId: ticket.id, approverId: item.approverId });
        await this.log(tx, ctx, "ticket.approval_requested", "ticket", ticket.id, { approverId: item.approverId, catalogItemId: item.id });
      }
      return ticket;
    });
  }

  /** Decisão do aprovador. Rejeitada, a requisição é cancelada. */
  decideTicket(ctx: TenantCtx, ticketId: string, d: Decision) {
    return this.tx(ctx, async (tx) => {
      const rows = await tx.select().from(ticketApprovals).where(eq(ticketApprovals.ticketId, ticketId)).for("update");
      if (!rows.length) throw notFound("approval");
      const mine = rows.find((r) => r.approverId === ctx.identityId && r.status === "pending");
      if (!mine) throw rows.some((r) => r.approverId === ctx.identityId) ? new ConflictException({ code: "already_decided" }) : new ForbiddenException({ code: "not_approver" });
      await tx.update(ticketApprovals).set({ status: d.decision, comment: d.comment ?? null, decidedAt: new Date() }).where(eq(ticketApprovals.id, mine.id));
      const overall = overallDecision(rows.map((r) => (r.id === mine.id ? d.decision : r.status)));
      const [cur] = await tx.select().from(tickets).where(eq(tickets.id, ticketId)).limit(1).for("update");
      const cancels = overall === "rejected" && cur!.status !== "cancelled";
      const patch = { approvalStatus: overall, ...(cancels ? await this.tickets.statusPatch(tx, cur!, "cancelled") : {}) };
      const [t] = await tx.update(tickets).set(patch).where(eq(tickets.id, ticketId)).returning({ id: tickets.id, approvalStatus: tickets.approvalStatus, status: tickets.status });
      if (cancels) await this.tickets.requester.status(tx, ctx.tenantId, { ...cur!, status: "cancelled" }, ctx.identityId);
      await this.log(tx, ctx, `ticket.approval_${d.decision}`, "ticket", ticketId, { comment: d.comment ?? null, overall,
        changes: cancels ? { status: { from: cur!.status, to: "cancelled" } } : undefined });
      return t!;
    });
  }

  /** O que espera a minha decisão: requisições e mudanças. */
  pendingForMe(ctx: TenantCtx) {
    return this.tx(ctx, async (tx) => {
      const t = await tx.select({ id: tickets.id, number: tickets.number, subject: tickets.subject, priority: tickets.priority, requestedAt: ticketApprovals.createdAt })
        .from(ticketApprovals).innerJoin(tickets, eq(tickets.id, ticketApprovals.ticketId))
        .where(and(eq(ticketApprovals.approverId, ctx.identityId), eq(ticketApprovals.status, "pending"))).orderBy(desc(ticketApprovals.createdAt));
      const c = await tx.select({ id: changes.id, number: changes.number, title: changes.title, risk: changes.risk, type: changes.type,
        plannedStart: changes.plannedStart, requestedAt: changeApprovals.createdAt })
        .from(changeApprovals).innerJoin(changes, eq(changes.id, changeApprovals.changeId))
        .where(and(eq(changeApprovals.approverId, ctx.identityId), eq(changeApprovals.status, "pending"), eq(changes.status, "pending_approval")))
        .orderBy(desc(changeApprovals.createdAt));
      return { tickets: t, changes: c };
    });
  }

  /** Quem pode aprovar: membros ativos da equipe (não solicitantes). */
  approvers(ctx: TenantCtx) {
    return this.tx(ctx, async (tx) => (await tx.select({ identityId: memberships.identityId, name: identities.name, role: memberships.role })
      .from(memberships).innerJoin(identities, eq(identities.id, memberships.identityId))
      .where(isNull(memberships.deactivatedAt)).orderBy(asc(identities.name))).filter((m) => m.role !== "requester"));
  }
}

const uuid = new ParseUUIDPipe({ version: undefined });

@Controller("catalog")
@Tenant(...STAFF)
export class CatalogController {
  constructor(private readonly svc: CatalogService) {}

  @Get() list(@Ctx() c: TenantCtx, @Query("all") all?: string) { return this.svc.list(c, all === "1" && MANAGERS.includes(c.role)); }
  @Post() @Roles(...MANAGERS)
  create(@Ctx() c: TenantCtx, @Body(new ZodPipe(createItemSchema)) b: ItemInput) { return this.svc.create(c, b); }
  @Patch(":id") @Roles(...MANAGERS)
  update(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(catalogItemSchema)) b: ItemInput) { return this.svc.update(c, id, b); }
  @Post(":id/requests")
  request(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(requestSchema)) b: RequestInput) { return this.svc.request(c, id, b); }
}

@Controller("approvals")
@Tenant(...STAFF)
export class ApprovalsController {
  constructor(private readonly svc: CatalogService) {}

  @Get("mine") mine(@Ctx() c: TenantCtx) { return this.svc.pendingForMe(c); }
  @Get("approvers") approvers(@Ctx() c: TenantCtx) { return this.svc.approvers(c); }
  @Post("tickets/:id") @HttpCode(200)
  decideTicket(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(decisionSchema)) b: Decision) { return this.svc.decideTicket(c, id, b); }
}
