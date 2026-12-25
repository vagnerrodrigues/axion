import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { sql } from "drizzle-orm";
import { withContext, type Db } from "@axion/db";
import { InjectDb } from "../db/db.module.js";
import { AttachmentStore } from "../desk/attachment-store.js";
import { DeliveriesService } from "./deliveries.js";
import { FlowRuntime } from "./flow.runtime.js";

interface Claimed { id: string; tenant_id: string; attempts: number }
const POLL_MS = 2_000;
const SWEEP_MS = 60_000;
const BATCH = 10;

/**
 * Fila do Flow, dentro do processo da API (como a triagem, ADR-012). FLOW_WORKER=off desliga neste processo.
 * Várias réplicas podem rodar: a reserva no banco não entrega o mesmo trabalho duas vezes.
 */
@Injectable()
export class FlowWorker implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger("FlowWorker");
  private timer?: NodeJS.Timeout;
  private stopped = false;
  private lastSweep = 0;
  constructor(@InjectDb() private readonly db: Db, private readonly runtime: FlowRuntime, private readonly deliveries: DeliveriesService, private readonly files: AttachmentStore) {}

  onApplicationBootstrap() { if (process.env.FLOW_WORKER !== "off") this.schedule(POLL_MS); }
  onApplicationShutdown() { this.stopped = true; clearTimeout(this.timer); }

  private schedule(ms: number) {
    if (this.stopped) return;
    this.timer = setTimeout(() => this.loop(), ms);
    this.timer.unref();
  }
  private async loop() {
    let n = 0;
    try {
      if (Date.now() - this.lastSweep >= SWEEP_MS) { this.lastSweep = Date.now(); await this.sweep(); }
      n = await this.runOnce();
    } catch (e) { this.log.warn(`fila de fluxos: ${(e as Error).message}`); }
    this.schedule(n ? 0 : POLL_MS); // etapa curta puxa a próxima sem esperar o próximo ciclo
  }

  private claim(fn: "flow_events_claim" | "flow_jobs_claim" | "flow_tasks_overdue" | "webhook_deliveries_claim", limit = BATCH) {
    return withContext(this.db, {}, (tx) => tx.execute(sql`SELECT * FROM ${sql.identifier(fn)}(${limit})`)) as unknown as Promise<Claimed[]>;
  }

  /** Um ciclo: eventos em ordem, depois as etapas prontas. Devolve quantos trabalhos pegou. */
  async runOnce(): Promise<number> {
    const events = await this.claim("flow_events_claim");
    for (const e of events) await this.runtime.processEvent(e.tenant_id, e.id, e.attempts);
    const jobs = await this.claim("flow_jobs_claim");
    await Promise.all(jobs.map((j) => this.runtime.processJob(j.tenant_id, j.id, j.attempts).catch((e) => this.log.warn(`etapa ${j.id}: ${(e as Error).message}`))));
    const sends = await this.claim("webhook_deliveries_claim");
    await Promise.all(sends.map((d) => this.deliveries.send(d.tenant_id, d.id, d.attempts).catch((e) => this.log.warn(`envio ${d.id}: ${(e as Error).message}`))));
    return events.length + jobs.length + sends.length;
  }

  /** Relógio de SLA do Desk (estouros e avisos) e das etapas de pessoa. */
  async sweep() {
    await withContext(this.db, {}, (tx) => tx.execute(sql`SELECT flow_sla_sweep(), webhook_deliveries_purge()`));
    const unused = (await withContext(this.db, {}, (tx) => tx.execute(sql`SELECT * FROM flow_files_purge(200)`))) as unknown as { storage_key: string }[];
    for (const f of unused) await this.files.remove(f.storage_key).catch((e) => this.log.warn(`arquivo ${f.storage_key}: ${(e as Error).message}`));
    for (const j of await this.claim("flow_tasks_overdue", 100)) await this.runtime.overdue(j.tenant_id, j.id).catch((e) => this.log.warn(`prazo da etapa ${j.id}: ${(e as Error).message}`));
  }
}
