import {
  Body, ConflictException, Controller, ForbiddenException, Get, GoneException, Header, HttpCode, Injectable, Logger, Module,
  NotFoundException, Param, ParseUUIDPipe, Post, Query, Req, type OnApplicationBootstrap, type OnApplicationShutdown,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { and, desc, eq, gt, isNull, or, sql } from "drizzle-orm";
import type { Request } from "express";
import { z } from "zod";
import { clientContacts, surveys, tenants, tickets, withContext, type Db, type Tx } from "@axion/db";
import { AuthModule } from "../auth/auth.module.js";
import { hashToken } from "../auth/tokens.js";
import { Ctx, Tenant, TenantGuard, type TenantCtx } from "../common/tenant.guard.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { InjectDb } from "../db/db.module.js";
import { listSurveys, saveAnswer, sendNps, surveySummary, validScore, type SurveyFilter, type SurveyRow } from "./surveys.js";

const answerSchema = z.object({ score: z.number().int().min(0).max(10), comment: z.string().trim().max(2000).optional() });
type Answer = z.infer<typeof answerSchema>;
const filterSchema = z.object({
  kind: z.enum(["csat", "nps"]).optional(), ticketId: z.uuid().optional(), clientOrgId: z.uuid().optional(), technicianId: z.uuid().optional(),
  from: z.coerce.date().optional(), to: z.coerce.date().optional(),
});
const npsSchema = z.object({ clientOrgId: z.uuid() });

@Injectable()
export class SurveysService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger("Surveys");
  private timer?: NodeJS.Timeout;
  constructor(@InjectDb() private readonly db: Db) {}

  /** O disparo periódico de NPS roda junto do envio de e-mail; de hora em hora basta. */
  onApplicationBootstrap() {
    if (process.env.MAIL_WORKER === "off") return;
    this.timer = setInterval(() => void this.runNps().catch((e) => this.log.warn(`NPS periódico: ${(e as Error).message}`)), 3_600_000);
    this.timer.unref();
  }
  onApplicationShutdown() { clearInterval(this.timer); }

  async runNps() {
    const rows = (await withContext(this.db, {}, (tx) => tx.execute(sql`SELECT tenant_id FROM nps_tenants()`))) as unknown as { tenant_id: string }[];
    let created = 0;
    for (const { tenant_id: tenantId } of rows) created += await withContext(this.db, { tenantId }, (tx) => sendNps(tx, tenantId));
    return created;
  }

  private tx<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>) {
    return withContext(this.db, { tenantId: ctx.tenantId, identityId: ctx.identityId }, fn);
  }

  /** Técnico vê as respostas dos próprios atendimentos; o resto da equipe vê tudo. */
  private scope(ctx: TenantCtx, f: SurveyFilter): SurveyFilter {
    return ctx.role === "technician" ? { ...f, technicianId: ctx.identityId } : f;
  }
  list(ctx: TenantCtx, f: SurveyFilter) { return this.tx(ctx, async (tx) => ({ items: await listSurveys(tx, ctx.tenantId, this.scope(ctx, f), 200) })); }
  summary(ctx: TenantCtx, f: SurveyFilter) { return this.tx(ctx, (tx) => surveySummary(tx, ctx.tenantId, this.scope(ctx, f))); }
  nps(ctx: TenantCtx, clientOrgId: string) {
    return this.tx(ctx, async (tx) => ({ created: await sendNps(tx, ctx.tenantId, { clientOrgId, manual: true }) }));
  }

  // ---- Link público ----
  private async byToken<T>(token: string, fn: (tx: Tx, s: SurveyRow) => Promise<T>) {
    const [found] = (await withContext(this.db, {}, (tx) => tx.execute(sql`SELECT * FROM survey_by_token(${hashToken(token)})`))) as unknown as { id: string; tenant_id: string }[];
    if (!found) throw new NotFoundException({ code: "survey_not_found" });
    return withContext(this.db, { tenantId: found.tenant_id }, async (tx) => {
      const [s] = await tx.select().from(surveys).where(eq(surveys.id, found.id));
      if (!s) throw new NotFoundException({ code: "survey_not_found" });
      return fn(tx, s);
    });
  }

  publicGet(token: string) {
    return this.byToken(token, async (tx, s) => {
      const [org] = await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, s.tenantId));
      const [t] = s.ticketId ? await tx.select({ number: tickets.number, subject: tickets.subject }).from(tickets).where(eq(tickets.id, s.ticketId)) : [];
      return { kind: s.kind, organization: org!.name, ticket: t ?? null,
        state: s.answeredAt ? "answered" as const : s.expiresAt < new Date() ? "expired" as const : "open" as const };
    });
  }

  private async answer(tx: Tx, s: SurveyRow, a: Answer, via: "link" | "portal", actorId: string | null, ip: string | null) {
    if (s.answeredAt) throw new ConflictException({ code: "already_answered" });
    if (s.expiresAt < new Date()) throw new GoneException({ code: "survey_expired" });
    if (!validScore(s.kind, a.score)) throw new ConflictException({ code: "invalid_score" });
    if (!(await saveAnswer(tx, s, a.score, a.comment || null, via, actorId, ip))) throw new ConflictException({ code: "already_answered" });
    return { ok: true };
  }
  publicAnswer(token: string, a: Answer, ip: string | null) {
    return this.byToken(token, (tx, s) => this.answer(tx, s, a, "link", null, ip));
  }

  // ---- Portal ----
  private async mine(tx: Tx, ctx: TenantCtx) {
    const [c] = await tx.select({ id: clientContacts.id }).from(clientContacts).where(and(eq(clientContacts.tenantId, ctx.tenantId), eq(clientContacts.identityId, ctx.identityId))).limit(1);
    return and(eq(surveys.tenantId, ctx.tenantId), or(eq(surveys.identityId, ctx.identityId), c ? eq(surveys.contactId, c.id) : undefined));
  }

  /** Pesquisas em aberto da própria pessoa; com `ticketId`, a daquele chamado, respondida ou não. */
  portalList(ctx: TenantCtx, ticketId?: string) {
    return this.tx(ctx, async (tx) => ({
      items: await tx.select({ id: surveys.id, kind: surveys.kind, ticketId: surveys.ticketId, ticketNumber: tickets.number, ticketSubject: tickets.subject,
        score: surveys.score, comment: surveys.comment, answeredAt: surveys.answeredAt })
        .from(surveys).leftJoin(tickets, eq(tickets.id, surveys.ticketId))
        .where(and(await this.mine(tx, ctx), ticketId ? eq(surveys.ticketId, ticketId) : and(isNull(surveys.answeredAt), gt(surveys.expiresAt, new Date()))))
        .orderBy(desc(surveys.createdAt)).limit(10),
    }));
  }

  portalAnswer(ctx: TenantCtx, id: string, a: Answer) {
    return this.tx(ctx, async (tx) => {
      const [s] = await tx.select().from(surveys).where(and(eq(surveys.id, id), await this.mine(tx, ctx)));
      if (!s) throw new NotFoundException({ code: "survey_not_found" });
      return this.answer(tx, s, a, "portal", ctx.identityId, ctx.ip);
    });
  }
}

const PER_MIN = Number(process.env.PUBLIC_RATE_LIMIT_PER_MIN ?? 10);
const limit = (n: number) => Throttle({ default: { ttl: 60_000, limit: n } });
const uuid = new ParseUUIDPipe();

@Controller("public/surveys")
export class PublicSurveysController {
  constructor(private readonly svc: SurveysService) {}
  // Abrir o link nunca responde nada: verificadores de e-mail abrem links sozinhos.
  @Get(":token") @limit(PER_MIN * 6) @Header("Cache-Control", "no-store") get(@Param("token") token: string) { return this.svc.publicGet(token.slice(0, 200)); }
  @Post(":token") @HttpCode(200) @limit(PER_MIN)
  answer(@Param("token") token: string, @Body(new ZodPipe(answerSchema)) b: Answer, @Req() req: Request) { return this.svc.publicAnswer(token.slice(0, 200), b, req.ip ?? null); }
}

@Controller("surveys")
@Tenant("admin", "manager", "coordinator", "technician")
export class SurveysController {
  constructor(private readonly svc: SurveysService) {}
  @Get() list(@Ctx() c: TenantCtx, @Query(new ZodPipe(filterSchema)) f: SurveyFilter) { return this.svc.list(c, f); }
  @Get("summary") summary(@Ctx() c: TenantCtx, @Query(new ZodPipe(filterSchema)) f: SurveyFilter) { return this.svc.summary(c, f); }
  @Post("nps") @HttpCode(200)
  nps(@Ctx() c: TenantCtx, @Body(new ZodPipe(npsSchema)) b: { clientOrgId: string }) {
    if (!["admin", "manager"].includes(c.role)) throw new ForbiddenException({ code: "forbidden_role" });
    return this.svc.nps(c, b.clientOrgId);
  }
}

@Controller("portal/surveys")
@Tenant("requester")
export class PortalSurveysController {
  constructor(private readonly svc: SurveysService) {}
  @Get() list(@Ctx() c: TenantCtx, @Query("ticketId", new ParseUUIDPipe({ optional: true })) ticketId?: string) { return this.svc.portalList(c, ticketId); }
  @Post(":id") @HttpCode(200) answer(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(answerSchema)) b: Answer) { return this.svc.portalAnswer(c, id, b); }
}

@Module({ imports: [AuthModule], controllers: [PublicSurveysController, SurveysController, PortalSurveysController], providers: [SurveysService, TenantGuard] })
export class SurveysModule {}
