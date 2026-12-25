import { HttpException, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { eq, sql } from "drizzle-orm";
import { aiJobs, withContext, type Db } from "@axion/db";
import { InjectDb } from "../db/db.module.js";
import { AiGateway } from "./ai.gateway.js";
import { AiService } from "./ai.service.js";

interface Job { id: string; tenant_id: string; ticket_id: string; attempts: number }

const POLL_MS = 3_000;
const MAX_ATTEMPTS = 3;

/**
 * Fila da triagem automática, dentro do processo da API. AI_WORKER=off desliga (testes, réplica só de API).
 * Várias réplicas podem rodar: a reserva no banco (ai_jobs_claim) não entrega o mesmo chamado duas vezes.
 */
@Injectable()
export class AiWorker implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger("AiWorker");
  private timer?: NodeJS.Timeout;
  private stopped = false;
  constructor(@InjectDb() private readonly db: Db, private readonly gateway: AiGateway, private readonly ai: AiService) {}

  onApplicationBootstrap() {
    if (process.env.AI_WORKER === "off" || !this.gateway.enabled) return;
    this.schedule(POLL_MS);
  }
  onApplicationShutdown() { this.stopped = true; clearTimeout(this.timer); }

  private schedule(ms: number) {
    if (this.stopped) return;
    this.timer = setTimeout(() => this.loop(), ms);
    this.timer.unref();
  }

  private async loop() {
    const n = await this.runOnce().catch((e) => { this.log.warn(`fila de IA: ${(e as Error).message}`); return 0; });
    this.schedule(n === this.gateway.batch ? 0 : POLL_MS);
  }

  /** Reserva e processa um lote. Devolve quantos trabalhos pegou. */
  async runOnce(): Promise<number> {
    // Modelo fora do ar: os chamados esperam na fila sem gastar tentativa.
    if (!(await this.gateway.available())) return 0;
    const jobs = (await withContext(this.db, {}, (tx) => tx.execute(sql`SELECT * FROM ai_jobs_claim(${this.gateway.batch})`))) as unknown as Job[];
    await Promise.all(jobs.map((j) => this.process(j).catch((e) => this.log.warn(`triagem ${j.id}: ${(e as Error).message}`))));
    return jobs.length;
  }

  private async process(job: Job) {
    let r: { outcome: "done" | "skipped" | "retry"; reason?: string };
    try {
      r = await this.ai.autoTriage(job.tenant_id, job.ticket_id);
    } catch (e) {
      // Limite diário ou módulo desligado: não insiste; a equipe ainda pode pedir a análise no chamado.
      const code = e instanceof HttpException ? (e.getResponse() as { code?: string }).code : undefined;
      r = code === "ai_quota" || code === "module_disabled" ? { outcome: "skipped", reason: code }
        : { outcome: "retry", reason: code ?? (e as Error).name };
    }
    const set = r.outcome !== "retry" ? { status: r.outcome, reason: r.reason ?? null, finishedAt: new Date() }
      : job.attempts >= MAX_ATTEMPTS ? { status: "failed" as const, reason: r.reason?.slice(0, 200) ?? null, finishedAt: new Date() }
      : { status: "queued" as const, reason: r.reason?.slice(0, 200) ?? null, runAfter: new Date(Date.now() + 60_000 * 5 ** (job.attempts - 1)) };
    await withContext(this.db, { tenantId: job.tenant_id }, (tx) => tx.update(aiJobs).set(set).where(eq(aiJobs.id, job.id)));
    if (set.status === "failed" || r.reason === "ai_quota") await this.ai.noteUnclassified(job.tenant_id, job.ticket_id, r.reason === "ai_quota");
  }
}
