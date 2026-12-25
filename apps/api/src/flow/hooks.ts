import { createHash, randomBytes } from "node:crypto";
import {
  BadRequestException, Body, ConflictException, Controller, Delete, Get, Headers, HttpCode, Injectable, NotFoundException, Param, ParseUUIDPipe, PayloadTooLargeException, Post, Req, UnprocessableEntityException,
} from "@nestjs/common";
import { and, eq, sql } from "drizzle-orm";
import type { Request } from "express";
import { evaluate, FlowEngineError, render } from "@axion/flow";
import { flowHooks, flowInstances, flows, tickets, withContext, type Db } from "@axion/db";
import { AuditService } from "../audit/audit.service.js";
import { hashToken } from "../auth/tokens.js";
import { mapDbError, notFound } from "../common/errors.js";
import { Ctx, Tenant, type TenantCtx } from "../common/tenant.guard.js";
import { InjectDb } from "../db/db.module.js";
import { ItsmBase } from "../itsm/itsm.base.js";
import { requireModule } from "../platform/modules.js";
import { FlowRuntime } from "./flow.runtime.js";

const MAX_BODY = 64 * 1024;
const TRIGGER = "webhook.received";

/** A mesma chave de idempotência no mesmo fluxo dá sempre o mesmo id, e o banco só aceita uma execução por id. */
function eventId(flowId: string, key: string) {
  const h = createHash("sha256").update(`${flowId}:${key}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Webhook de entrada: outro sistema inicia um fluxo por um endereço secreto. */
@Injectable()
export class FlowHooksService extends ItsmBase {
  constructor(@InjectDb() db: Db, audit: AuditService, private readonly runtime: FlowRuntime) { super(db, audit); }

  get(ctx: TenantCtx, flowId: string) {
    return this.tx(ctx, async (tx) => {
      const [h] = await tx.select({ hint: flowHooks.hint, createdAt: flowHooks.createdAt, lastUsedAt: flowHooks.lastUsedAt }).from(flowHooks).where(eq(flowHooks.flowId, flowId)).limit(1);
      return { hook: h ?? null };
    });
  }

  /** Cria ou troca o endereço. O anterior para de valer na hora. */
  rotate(ctx: TenantCtx, flowId: string) {
    const token = randomBytes(32).toString("base64url");
    return this.tx(ctx, async (tx) => {
      await requireModule(tx, ctx.tenantId, "flow");
      const [f] = await tx.select({ name: flows.name, status: flows.status }).from(flows).where(eq(flows.id, flowId)).limit(1);
      if (!f || f.status === "archived") throw notFound("flow");
      const v = { tokenHash: hashToken(token), hint: token.slice(-4), createdBy: ctx.identityId, createdAt: new Date(), lastUsedAt: null };
      await tx.insert(flowHooks).values({ flowId, tenantId: ctx.tenantId, ...v }).onConflictDoUpdate({ target: flowHooks.flowId, set: v });
      await this.log(tx, ctx, "flow.hook_rotated", "flow", flowId, { name: f.name });
      return { path: `/v1/hooks/${token}`, hint: v.hint };
    });
  }

  remove(ctx: TenantCtx, flowId: string) {
    return this.tx(ctx, async (tx) => {
      const [h] = await tx.delete(flowHooks).where(eq(flowHooks.flowId, flowId)).returning({ flowId: flowHooks.flowId });
      if (!h) throw notFound("flow_hook");
      await this.log(tx, ctx, "flow.hook_removed", "flow", flowId);
    });
  }

  /** Começa na hora, para quem chamou saber se deu certo. As etapas rodam depois, na fila. */
  async receive(token: string, body: unknown, key: string | undefined, ip: string | null) {
    const [h] = await withContext(this.db, {}, (tx) => tx.execute(sql`SELECT * FROM flow_hook_resolve(${hashToken(token)})`)) as unknown as { tenant_id: string; flow_id: string }[];
    if (!h) throw new NotFoundException({ code: "unknown_hook" });
    if (body === null || typeof body !== "object" || Buffer.isBuffer(body)) throw new BadRequestException({ code: "json_required" });
    if (Buffer.byteLength(JSON.stringify(body)) > MAX_BODY) throw new PayloadTooLargeException({ code: "body_too_large" });
    if (key && key.length > 200) throw new BadRequestException({ code: "invalid_idempotency_key" });
    const { tenant_id: tenantId, flow_id: flowId } = h;
    return withContext(this.db, { tenantId }, async (tx) => {
      await requireModule(tx, tenantId, "flow");
      const [f] = await tx.select().from(flows).where(eq(flows.id, flowId)).limit(1);
      if (!f || f.status !== "active" || f.triggerType !== TRIGGER) throw new ConflictException({ code: "flow_not_active" });
      const id = key ? eventId(flowId, key) : undefined;
      if (id) {
        const [same] = await tx.select({ id: flowInstances.id }).from(flowInstances).where(and(eq(flowInstances.flowId, flowId), eq(flowInstances.eventId, id))).limit(1);
        if (same) return { started: false, reason: "duplicate", instanceId: same.id };
      }
      const event = { type: TRIGGER, body };
      const c = f.triggerConfig as { condition?: string; ticketNumber?: string };
      let ticketId: string | undefined;
      if (c.ticketNumber) {
        const n = /^#?(\d{1,9})$/.exec(render(c.ticketNumber, { event }).trim());
        const [t] = n ? await tx.select({ id: tickets.id }).from(tickets).where(eq(tickets.number, Number(n[1]))).limit(1) : [];
        if (!t) throw new UnprocessableEntityException({ code: "ticket_not_found" });
        ticketId = t.id;
      }
      const vars = { event, ...(ticketId ? { ticket: await this.runtime.ticketVars(tx, ticketId) } : {}) };
      if (c.condition && !evaluate(c.condition, vars)) return { started: false, reason: "condition" };
      const instanceId = await this.runtime.start(tx, tenantId, f, f.activeVersionId!, { ticketId, triggerType: TRIGGER, eventId: id, vars, ip });
      return instanceId ? { started: true, instanceId } : { started: false, reason: "already_running" };
    }).catch((e) => { throw e instanceof FlowEngineError ? new UnprocessableEntityException({ code: "flow_error", detail: e.message }) : e; }).catch(mapDbError);
  }
}

const uuid = new ParseUUIDPipe({ version: undefined });

@Controller("flows/:id/hook")
@Tenant("admin", "manager")
export class FlowHooksController {
  constructor(private readonly svc: FlowHooksService) {}
  @Get() get(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.get(c, id); }
  @Post() rotate(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.rotate(c, id); }
  @Delete() @HttpCode(204) remove(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.remove(c, id); }
}

/** Sem sessão: o segredo do endereço é a credencial. */
@Controller("hooks")
export class HooksController {
  constructor(private readonly svc: FlowHooksService) {}
  @Post(":token") @HttpCode(200)
  receive(@Param("token") token: string, @Body() body: unknown, @Headers("idempotency-key") key: string | undefined, @Req() req: Request) { return this.svc.receive(token, body ?? null, key, req.ip ?? null); }
}
