import {
  Body, Controller, Get, Header, Injectable, Logger, Module, NotFoundException, Param, Put, Query,
  type OnApplicationBootstrap, type OnApplicationShutdown,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { desc, eq, gte, isNull, or, sql } from "drizzle-orm";
import { opsSefazPeriods, opsSefazPolls, opsStatusPages, withContext, type Db, type Tx } from "@axion/db";
import { z } from "zod";
import { AuditService } from "../audit/audit.service.js";
import { AuthModule } from "../auth/auth.module.js";
import { mapDbError } from "../common/errors.js";
import { Ctx, MANAGERS, Roles, STAFF, Tenant, TenantGuard, type TenantCtx } from "../common/tenant.guard.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { InjectDb } from "../db/db.module.js";
import { buildReport, type PeriodRow, type PollRow } from "./report.js";
import { fetchSefazPage, parseSefazPage, SEFAZ_URL, UFS } from "./sefaz.js";

const ufList = z.array(z.enum(UFS)).max(27).transform((a) => [...new Set(a)].sort());
export const statusPageSchema = z.object({
  slug: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/),
  enabled: z.boolean(),
  title: z.string().trim().max(120).nullish().transform((v) => v || null),
  ufs: ufList,
});
type StatusPageInput = z.infer<typeof statusPageSchema>;

const parseUfs = (q?: string) => (q ? q.split(",").map((s) => s.trim().toUpperCase()).filter((u) => (UFS as readonly string[]).includes(u)) : []);

/** Painel da SEFAZ (dado global) e a página pública de status de cada organização. */
@Injectable()
export class OpsService {
  constructor(@InjectDb() private readonly db: Db, private readonly audit: AuditService) {}

  private tx<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>) {
    return withContext(this.db, { tenantId: ctx.tenantId, identityId: ctx.identityId }, fn).catch(mapDbError);
  }

  /** Lê coletas e períodos (últimos 7 dias + abertos) e monta o painel. */
  async report(tx: Tx, ufs: readonly string[]) {
    const since = new Date(Date.now() - 7 * 24 * 3_600_000);
    const periods = await tx.select({
      authorizer: opsSefazPeriods.authorizer, service: opsSefazPeriods.service, status: opsSefazPeriods.status,
      startedAt: opsSefazPeriods.startedAt, endedAt: opsSefazPeriods.endedAt, lastSeenAt: opsSefazPeriods.lastSeenAt,
    }).from(opsSefazPeriods).where(or(isNull(opsSefazPeriods.endedAt), gte(opsSefazPeriods.endedAt, since)));
    const cols = { polledAt: opsSefazPolls.polledAt, sourceCheckedAt: opsSefazPolls.sourceCheckedAt, ok: opsSefazPolls.ok, error: opsSefazPolls.error, avgTimes: opsSefazPolls.avgTimes };
    const [last] = await tx.select(cols).from(opsSefazPolls).orderBy(desc(opsSefazPolls.polledAt)).limit(1);
    const [lastOk] = last?.ok ? [last] : await tx.select(cols).from(opsSefazPolls).where(eq(opsSefazPolls.ok, true)).orderBy(desc(opsSefazPolls.polledAt)).limit(1);
    return buildReport(periods as PeriodRow[], (last ?? null) as PollRow | null, (lastOk ?? null) as PollRow | null, new Date(), ufs);
  }

  /** Tela interna: filtra pelas UFs pedidas; sem filtro, usa as UFs da página de status (se houver). */
  sefaz(ctx: TenantCtx, ufsQuery?: string) {
    return this.tx(ctx, async (tx) => {
      const [page] = await tx.select({ ufs: opsStatusPages.ufs }).from(opsStatusPages).limit(1);
      const watched = page?.ufs ?? [];
      const ufs = ufsQuery === undefined ? watched : parseUfs(ufsQuery);
      return { ...(await this.report(tx, ufs)), filterUfs: ufs, watchedUfs: watched };
    });
  }

  statusPage(ctx: TenantCtx) {
    return this.tx(ctx, async (tx) => {
      const [p] = await tx.select({ slug: opsStatusPages.slug, enabled: opsStatusPages.enabled, title: opsStatusPages.title, ufs: opsStatusPages.ufs, updatedAt: opsStatusPages.updatedAt })
        .from(opsStatusPages).limit(1);
      return p ?? null;
    });
  }

  saveStatusPage(ctx: TenantCtx, input: StatusPageInput) {
    return this.tx(ctx, async (tx) => {
      const values = { slug: input.slug, enabled: input.enabled, title: input.title, ufs: input.ufs, updatedBy: ctx.identityId, updatedAt: new Date() };
      const [p] = await tx.insert(opsStatusPages).values({ tenantId: ctx.tenantId, ...values })
        .onConflictDoUpdate({ target: opsStatusPages.tenantId, set: values })
        .returning({ slug: opsStatusPages.slug, enabled: opsStatusPages.enabled, title: opsStatusPages.title, ufs: opsStatusPages.ufs, updatedAt: opsStatusPages.updatedAt });
      await this.audit.record(tx, { tenantId: ctx.tenantId, actorType: "user", actorId: ctx.identityId, action: "ops.status_page_saved",
        targetType: "status_page", targetId: ctx.tenantId, metadata: { slug: input.slug, enabled: input.enabled, ufs: input.ufs }, ip: ctx.ip });
      return p!;
    });
  }

  /** Página pública: sem login, sem dado interno (nada de mensagem de erro da coleta). */
  publicPage(slug: string) {
    return withContext(this.db, {}, async (tx) => {
      const rows = (await tx.execute(sql`SELECT title, org_name, ufs FROM ops_public_status_page(${slug})`)) as unknown as { title: string; org_name: string; ufs: string[] }[];
      const page = rows[0];
      if (!page) throw new NotFoundException({ code: "not_found", resource: "status_page" });
      const r = await this.report(tx, page.ufs);
      return {
        title: page.title, organization: page.org_name, ufs: page.ufs,
        ...r, lastPoll: r.lastPoll && { ...r.lastPoll, error: null },
      };
    });
  }
}

const POLL_MS = () => Math.max(60, Number(process.env.SEFAZ_MONITOR_INTERVAL_SEC ?? 300)) * 1000;

/**
 * Coletor: lê o portal da NF-e a cada SEFAZ_MONITOR_INTERVAL_SEC (padrão 5 min, mínimo 1 min) dentro do
 * processo da API. SEFAZ_MONITOR=off desliga (testes, ambientes sem internet). Várias réplicas podem
 * rodar: a função do banco serializa as gravações e ignora coletas fora de ordem.
 */
@Injectable()
export class SefazMonitor implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger("SefazMonitor");
  private timer?: NodeJS.Timeout;
  private running = false;
  constructor(@InjectDb() private readonly db: Db) {}

  onApplicationBootstrap() {
    if ((process.env.SEFAZ_MONITOR ?? "on") === "off") return;
    this.timer = setTimeout(() => this.loop(), 5_000);
    this.timer.unref();
  }
  onApplicationShutdown() { clearTimeout(this.timer); }

  private async loop() {
    await this.pollOnce().catch((e) => this.log.warn(`coleta falhou: ${(e as Error).message}`));
    this.timer = setTimeout(() => this.loop(), POLL_MS());
    this.timer.unref();
  }

  /** Uma coleta: baixa, interpreta e grava (sucesso ou falha). Devolve as transições de estado. */
  async pollOnce(fetchHtml: () => Promise<string> = () => fetchSefazPage(process.env.SEFAZ_MONITOR_URL || SEFAZ_URL)) {
    if (this.running) return [];
    this.running = true;
    const started = Date.now();
    try {
      let snapshot: ReturnType<typeof parseSefazPage> | null = null;
      let error: string | null = null;
      try { snapshot = parseSefazPage(await fetchHtml()); } catch (e) {
        const err = e as Error & { code?: string; cause?: { code?: string } };
        // Código do erro de rede/TLS junto (ex.: UNABLE_TO_GET_ISSUER_CERT_LOCALLY): é o que se procura no log.
        const code = err.code ?? err.cause?.code;
        error = [code, err.message].filter((x, i, a) => x && a.indexOf(x) === i).join(": ") || "error";
      }
      const rows = snapshot?.cells ?? [];
      const res = (await withContext(this.db, {}, (tx) => tx.execute(sql`
        SELECT ops_sefaz_record(${new Date(started).toISOString()}::timestamptz, ${snapshot?.checkedAt?.toISOString() ?? null}::timestamptz,
                                ${!!snapshot}, ${error}, ${Date.now() - started}, ${JSON.stringify(snapshot?.avgTimes ?? {})}::jsonb,
                                ${JSON.stringify(rows)}::jsonb) AS changes`))) as unknown as { changes: { authorizer: string; service: string; from: string | null; to: string }[] }[];
      const changes = res[0]?.changes ?? [];
      for (const c of changes) if (c.from) this.log.log(`${c.authorizer} ${c.service}: ${c.from} → ${c.to}`);
      if (error) this.log.warn(`portal da NF-e sem leitura: ${error}`);
      return changes;
    } finally {
      this.running = false;
    }
  }
}

@Controller("ops")
@Tenant(...STAFF)
export class OpsController {
  constructor(private readonly svc: OpsService) {}

  /** ?ufs=SP,MG filtra; ?ufs= (vazio) mostra todos; sem o parâmetro, usa as UFs da página de status. */
  @Get("sefaz") @Header("Cache-Control", "no-store")
  sefaz(@Ctx() c: TenantCtx, @Query("ufs") ufs?: string) { return this.svc.sefaz(c, ufs); }

  @Get("status-page") statusPage(@Ctx() c: TenantCtx) { return this.svc.statusPage(c); }

  @Put("status-page") @Roles(...MANAGERS)
  save(@Ctx() c: TenantCtx, @Body(new ZodPipe(statusPageSchema)) b: StatusPageInput) { return this.svc.saveStatusPage(c, b); }
}

/** Público: a página de status que a organização divulga para os clientes dela. */
@Controller("public/status")
export class PublicStatusController {
  constructor(private readonly svc: OpsService) {}

  @Get(":slug") @Throttle({ default: { ttl: 60_000, limit: 60 } }) @Header("Cache-Control", "public, max-age=30")
  page(@Param("slug") slug: string) {
    if (!/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/i.test(slug)) throw new NotFoundException({ code: "not_found", resource: "status_page" });
    return this.svc.publicPage(slug);
  }
}

@Module({
  imports: [AuthModule],
  controllers: [OpsController, PublicStatusController],
  providers: [OpsService, SefazMonitor, TenantGuard],
  exports: [SefazMonitor, OpsService],
})
export class OpsModule {}
