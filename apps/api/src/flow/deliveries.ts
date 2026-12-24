import { Controller, ConflictException, Get, HttpCode, Injectable, Logger, Param, ParseUUIDPipe, Post, Query } from "@nestjs/common";
import { and, desc, eq, lt } from "drizzle-orm";
import { z } from "zod";
import { tickets, webhookDeliveries, webhookEndpoints, withContext, type Db } from "@axion/db";
import { AuditService } from "../audit/audit.service.js";
import { notFound } from "../common/errors.js";
import { Ctx, Tenant, type TenantCtx } from "../common/tenant.guard.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { InjectDb } from "../db/db.module.js";
import { ItsmBase } from "../itsm/itsm.base.js";
import { tenantLimits } from "../platform/modules.js";
import { FlowRuntime } from "./flow.runtime.js";
import { OutboundError } from "./safe-fetch.js";
import { WebhookService } from "./webhooks.js";

const MAX_ATTEMPTS = 5;
const listSchema = z.object({ before: z.uuid().optional(), limit: z.coerce.number().int().min(1).max(100).default(20) });
type List = z.infer<typeof listSchema>;

/** Eventos do Desk para os destinos que assinaram. Nascem no banco, junto com a mudança (flow_emit). */
@Injectable()
export class DeliveriesService extends ItsmBase {
  private readonly logger = new Logger("Webhook");
  constructor(@InjectDb() db: Db, audit: AuditService, private readonly hooks: WebhookService, private readonly runtime: FlowRuntime) { super(db, audit); }

  async send(tenantId: string, id: string, attempts: number) {
    const set = (v: Partial<typeof webhookDeliveries.$inferInsert>) => withContext(this.db, { tenantId }, (tx) =>
      tx.update(webhookDeliveries).set(v).where(and(eq(webhookDeliveries.id, id), eq(webhookDeliveries.status, "queued"))));
    try {
      const job = await withContext(this.db, { tenantId }, async (tx) => {
        const [d] = await tx.select().from(webhookDeliveries).where(eq(webhookDeliveries.id, id)).limit(1);
        if (!d || d.status !== "queued") return null;
        if (!(await tenantLimits(tx, tenantId)).modules.flow) throw new OutboundError("module_disabled", false);
        return { d, target: await this.hooks.target(tx, d.endpointId), ticket: d.ticketId ? await this.runtime.ticketVars(tx, d.ticketId) : null };
      });
      if (!job) return;
      const { d, target, ticket } = job;
      // O chamado vai como está agora; `data` diz o que mudou neste evento.
      const r = await this.hooks.deliver(target, d.id, { id: d.id, type: d.event, occurredAt: d.createdAt.toISOString(), data: d.payload, ticket });
      await set({ status: "delivered", responseStatus: r.status, error: null, finishedAt: new Date(), runAfter: null });
    } catch (e) {
      const err = e instanceof OutboundError ? e : new OutboundError((e as Error).name, true);
      const http = /^http_(\d{3})$/.exec(err.code);
      this.logger.warn(`envio ${id} (${attempts}): ${err.code}`);
      await set({ error: err.code.slice(0, 500), responseStatus: http ? Number(http[1]) : null,
        ...(err.retryable && attempts < MAX_ATTEMPTS ? { runAfter: new Date(Date.now() + 30_000 * 4 ** (attempts - 1)) } : { status: "failed" as const, finishedAt: new Date(), runAfter: null }) });
    }
  }

  list(ctx: TenantCtx, endpointId: string, f: List) {
    return this.tx(ctx, async (tx) => {
      const items = await tx.select({ id: webhookDeliveries.id, event: webhookDeliveries.event, status: webhookDeliveries.status, attempts: webhookDeliveries.attempts, responseStatus: webhookDeliveries.responseStatus,
        error: webhookDeliveries.error, createdAt: webhookDeliveries.createdAt, finishedAt: webhookDeliveries.finishedAt, ticketId: webhookDeliveries.ticketId, ticketNumber: tickets.number })
        .from(webhookDeliveries).leftJoin(tickets, eq(tickets.id, webhookDeliveries.ticketId))
        .where(and(eq(webhookDeliveries.endpointId, endpointId), f.before ? lt(webhookDeliveries.id, f.before) : undefined)).orderBy(desc(webhookDeliveries.id)).limit(f.limit);
      return { items, nextBefore: items.length === f.limit ? items.at(-1)!.id : null };
    });
  }

  ping(ctx: TenantCtx, endpointId: string) {
    return this.tx(ctx, async (tx) => {
      const [e] = await tx.select({ id: webhookEndpoints.id }).from(webhookEndpoints).where(eq(webhookEndpoints.id, endpointId)).limit(1);
      if (!e) throw notFound("webhook_endpoint");
      const [d] = await tx.insert(webhookDeliveries).values({ tenantId: ctx.tenantId, endpointId, event: "ping" }).returning({ id: webhookDeliveries.id });
      return d!;
    });
  }

  retry(ctx: TenantCtx, endpointId: string, id: string) {
    return this.tx(ctx, async (tx) => {
      const mine = and(eq(webhookDeliveries.id, id), eq(webhookDeliveries.endpointId, endpointId));
      const [d] = await tx.update(webhookDeliveries).set({ status: "queued", attempts: 0, error: null, responseStatus: null, finishedAt: null, runAfter: new Date() })
        .where(and(mine, eq(webhookDeliveries.status, "failed"))).returning({ id: webhookDeliveries.id });
      if (d) return d;
      const [seen] = await tx.select({ id: webhookDeliveries.id }).from(webhookDeliveries).where(mine).limit(1);
      throw seen ? new ConflictException({ code: "not_failed" }) : notFound("webhook_delivery");
    });
  }
}

const uuid = new ParseUUIDPipe({ version: undefined });

@Controller("webhook-endpoints/:id")
@Tenant("admin", "manager")
export class DeliveriesController {
  constructor(private readonly svc: DeliveriesService) {}
  @Get("deliveries") list(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Query(new ZodPipe(listSchema)) q: List) { return this.svc.list(c, id, q); }
  @Post("ping") ping(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.ping(c, id); }
  @Post("deliveries/:deliveryId/retry") @HttpCode(200) retry(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Param("deliveryId", uuid) d: string) { return this.svc.retry(c, id, d); }
}
