import { createHmac, randomBytes } from "node:crypto";
import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post, ServiceUnavailableException } from "@nestjs/common";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { flowVersions, flows, webhookEndpoints, type Db, type Tx } from "@axion/db";
import { AuditService } from "../audit/audit.service.js";
import { encryptionKey, open, seal } from "../auth/totp.js";
import { notFound } from "../common/errors.js";
import { Ctx, Tenant, type TenantCtx } from "../common/tenant.guard.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { InjectDb } from "../db/db.module.js";
import { ItsmBase } from "../itsm/itsm.base.js";
import { checkUrl, OutboundError, safePost } from "./safe-fetch.js";

/** Eventos que um destino pode assinar. A mesma lista está no CHECK da tabela. */
const EVENTS = ["ticket.created", "ticket.status_changed", "ticket.updated", "ticket.message_added", "sla.breached"] as const;
const events = z.array(z.enum(EVENTS)).max(EVENTS.length).transform((e) => [...new Set(e)]);
const createSchema = z.object({ name: z.string().trim().min(1).max(120), url: z.string().trim().max(2000), enabled: z.boolean().default(true), events: events.default([]) });
const updateSchema = z.object({ name: z.string().trim().min(1).max(120).optional(), url: z.string().trim().max(2000).optional(), enabled: z.boolean().optional(), rotateSecret: z.boolean().optional(), events: events.optional() });
type Create = z.infer<typeof createSchema>;
type Update = z.infer<typeof updateSchema>;

const PUBLIC = { id: webhookEndpoints.id, name: webhookEndpoints.name, url: webhookEndpoints.url, enabled: webhookEndpoints.enabled, events: webhookEndpoints.events, createdAt: webhookEndpoints.createdAt, updatedAt: webhookEndpoints.updatedAt };
const valid = (url: string) => { try { return checkUrl(url).toString(); } catch (e) { throw new BadRequestException({ code: "invalid_url", reason: (e as OutboundError).code }); } };
/** Só host nos registros: a URL pode levar token no caminho. */
const host = (url: string) => new URL(url).host;

/** Destinos de webhook de saída. O segredo aparece uma vez, ao criar ou trocar; no banco fica cifrado. */
@Injectable()
export class WebhookService extends ItsmBase {
  constructor(@InjectDb() db: Db, audit: AuditService) { super(db, audit); }

  private newSecret() {
    const key = encryptionKey();
    if (!key) throw new ServiceUnavailableException({ code: "encryption_unavailable" });
    const secret = `whsec_${randomBytes(24).toString("base64url")}`;
    return { secret, sealed: seal(secret, key) };
  }

  list(ctx: TenantCtx) { return this.tx(ctx, (tx) => tx.select(PUBLIC).from(webhookEndpoints).orderBy(asc(webhookEndpoints.name))); }

  create(ctx: TenantCtx, input: Create) {
    const url = valid(input.url);
    const { secret, sealed } = this.newSecret();
    return this.tx(ctx, async (tx) => {
      const [row] = await tx.insert(webhookEndpoints).values({ tenantId: ctx.tenantId, name: input.name, url, enabled: input.enabled, events: input.events, secretSealed: sealed, createdBy: ctx.identityId }).returning(PUBLIC);
      await this.log(tx, ctx, "webhook_endpoint.created", "webhook_endpoint", row!.id, { name: input.name, host: host(url), events: input.events });
      return { ...row!, secret };
    });
  }

  update(ctx: TenantCtx, id: string, input: Update) {
    const url = input.url === undefined ? undefined : valid(input.url);
    const rotated = input.rotateSecret ? this.newSecret() : null;
    return this.tx(ctx, async (tx) => {
      const [row] = await tx.update(webhookEndpoints).set({ name: input.name, url, enabled: input.enabled, events: input.events, secretSealed: rotated?.sealed, updatedAt: new Date() })
        .where(eq(webhookEndpoints.id, id)).returning(PUBLIC);
      if (!row) throw notFound("webhook_endpoint");
      await this.log(tx, ctx, "webhook_endpoint.updated", "webhook_endpoint", id, { name: input.name, host: url && host(url), enabled: input.enabled, events: input.events, rotatedSecret: !!rotated || undefined });
      return { ...row, ...(rotated ? { secret: rotated.secret } : {}) };
    });
  }

  remove(ctx: TenantCtx, id: string) {
    return this.tx(ctx, async (tx) => {
      const used = await tx.select({ id: flows.id, name: flows.name, xml: flowVersions.xml }).from(flows).innerJoin(flowVersions, eq(flowVersions.id, flows.activeVersionId)).where(eq(flows.status, "active"));
      const by = used.filter((f) => f.xml.includes(id));
      if (by.length) throw new ConflictException({ code: "endpoint_in_use", flows: by.map(({ id: flowId, name }) => ({ id: flowId, name })) });
      const [row] = await tx.delete(webhookEndpoints).where(eq(webhookEndpoints.id, id)).returning({ name: webhookEndpoints.name });
      if (!row) throw notFound("webhook_endpoint");
      await this.log(tx, ctx, "webhook_endpoint.deleted", "webhook_endpoint", id, { name: row.name });
    });
  }

  /** Lido dentro da transação; o envio acontece fora dela. */
  async target(tx: Tx, id: string) {
    const [e] = await tx.select().from(webhookEndpoints).where(eq(webhookEndpoints.id, id)).limit(1);
    if (!e) throw new OutboundError("endpoint_missing", false);
    if (!e.enabled) throw new OutboundError("endpoint_disabled", false);
    const key = encryptionKey();
    if (!key) throw new OutboundError("encryption_unavailable", false);
    return { name: e.name, url: e.url, secret: open(e.secretSealed, key) };
  }

  /** Assinatura: HMAC-SHA256 de "<timestamp>.<corpo>". O id da entrega se repete nas novas tentativas (idempotência no destino). */
  async deliver(t: { url: string; secret: string }, deliveryId: string, payload: unknown) {
    const body = JSON.stringify(payload);
    const ts = Math.floor(Date.now() / 1000);
    const sig = createHmac("sha256", t.secret).update(`${ts}.${body}`).digest("hex");
    const r = await safePost(t.url, body, { "X-Axion-Delivery": deliveryId, "X-Axion-Signature": `t=${ts},v1=${sig}` });
    if (r.status < 200 || r.status >= 300) throw new OutboundError(`http_${r.status}`, r.status === 408 || r.status === 429 || r.status >= 500);
    let data: unknown = null;
    try { data = JSON.parse(r.body); } catch { /* resposta sem JSON: só o status interessa */ }
    return { status: r.status, data };
  }
}

const uuid = new ParseUUIDPipe({ version: undefined });

@Controller("webhook-endpoints")
@Tenant("admin", "manager")
export class WebhookController {
  constructor(private readonly svc: WebhookService) {}
  @Get() list(@Ctx() c: TenantCtx) { return this.svc.list(c); }
  @Post() create(@Ctx() c: TenantCtx, @Body(new ZodPipe(createSchema)) b: Create) { return this.svc.create(c, b); }
  @Patch(":id") update(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(updateSchema)) b: Update) { return this.svc.update(c, id, b); }
  @Delete(":id") @HttpCode(204) remove(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.remove(c, id); }
}
