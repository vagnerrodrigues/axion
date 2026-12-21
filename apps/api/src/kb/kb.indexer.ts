import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { and, eq, sql } from "drizzle-orm";
import { kbArticles, kbChunks, kbIndex, withContext, type Db } from "@axion/db";
import { InjectDb } from "../db/db.module.js";
import { Embeddings, splitChunks } from "./embeddings.js";

interface Job { tenant_id: string; article_id: string; revision: string; attempts: number }

const POLL_MS = 3_000;
const BATCH = 4;
/** Trechos por chamada ao modelo: em CPU, um artigo longo de uma vez só estoura o tempo. */
const EMBED_BATCH = 8;

/**
 * Indexa os artigos publicados, dentro do processo da API. KB_INDEXER=off desliga (testes, réplica só de API).
 * Várias réplicas podem rodar: a reserva no banco (kb_index_claim) não entrega o mesmo artigo duas vezes.
 */
@Injectable()
export class KbIndexer implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger("KbIndexer");
  private timer?: NodeJS.Timeout;
  private stopped = false;
  constructor(@InjectDb() private readonly db: Db, private readonly embeddings: Embeddings) {}

  onApplicationBootstrap() {
    if (process.env.KB_INDEXER === "off" || !this.embeddings.enabled) return;
    this.schedule(0, () => this.requeue());
  }
  onApplicationShutdown() { this.stopped = true; clearTimeout(this.timer); }

  private schedule(ms: number, before?: () => Promise<unknown>) {
    if (this.stopped) return;
    this.timer = setTimeout(async () => {
      try {
        await before?.();
        const n = await this.runOnce();
        this.schedule(n === BATCH ? 0 : POLL_MS);
      } catch (e) {
        this.log.warn(`fila de indexação: ${(e as Error).message}`);
        this.schedule(POLL_MS, before);
      }
    }, ms);
    this.timer.unref();
  }

  /** Modelo trocado desde a última subida: tudo volta para a fila. */
  requeue() {
    return withContext(this.db, {}, (tx) => tx.execute(sql`SELECT kb_index_requeue(${this.embeddings.model})`));
  }

  /** Reserva e processa um lote. Devolve quantos artigos pegou. */
  async runOnce(): Promise<number> {
    const jobs = (await withContext(this.db, {}, (tx) => tx.execute(sql`SELECT * FROM kb_index_claim(${BATCH})`))) as unknown as Job[];
    for (const j of jobs) await this.process(j).catch((e) => this.retry(j, e as Error));
    return jobs.length;
  }

  private async process(job: Job) {
    const ctx = { tenantId: job.tenant_id };
    const mine = and(eq(kbIndex.articleId, job.article_id), eq(kbIndex.revision, job.revision));
    const [a] = await withContext(this.db, ctx, (tx) => tx.select({ title: kbArticles.title, body: kbArticles.body })
      .from(kbArticles).innerJoin(kbIndex, eq(kbIndex.articleId, kbArticles.id)).where(mine));
    if (!a) return; // editado ou arquivado depois da reserva: a fila já tem a versão nova
    const chunks = splitChunks(a.body);
    const vectors: number[][] = [];
    for (let i = 0; i < chunks.length; i += EMBED_BATCH) {
      // O título vai junto: o trecho do meio do artigo sozinho não diz de que problema trata.
      vectors.push(...await this.embeddings.embed(chunks.slice(i, i + EMBED_BATCH).map((c) => `${a.title}\n\n${c}`), 60_000));
    }
    await withContext(this.db, ctx, async (tx) => {
      // Mesma ordem de travas de quem edita (artigo, depois fila): sem isso os dois podem se bloquear.
      await tx.select({ id: kbArticles.id }).from(kbArticles).where(eq(kbArticles.id, job.article_id)).for("key share");
      const done = await tx.update(kbIndex).set({ status: "indexed", model: this.embeddings.model, error: null, indexedAt: new Date() }).where(mine).returning({ id: kbIndex.articleId });
      if (!done.length) return;
      await tx.delete(kbChunks).where(eq(kbChunks.articleId, job.article_id));
      if (chunks.length) await tx.insert(kbChunks).values(chunks.map((content, chunkIndex) => ({
        tenantId: job.tenant_id, articleId: job.article_id, chunkIndex, content, embedding: vectors[chunkIndex]!, embeddingModel: this.embeddings.model,
      })));
    });
  }

  /** Falha não tem limite de tentativas: o motivo comum é o modelo ainda subindo, e tentar de novo não custa nada. */
  private retry(job: Job, e: Error) {
    this.log.warn(`artigo ${job.article_id}: ${e.message}`);
    const wait = Math.min(5_000 * 2 ** Math.min(job.attempts - 1, 6), 300_000);
    return withContext(this.db, { tenantId: job.tenant_id }, (tx) => tx.update(kbIndex)
      .set({ status: "queued", error: e.message.slice(0, 200), runAfter: new Date(Date.now() + wait) })
      .where(and(eq(kbIndex.articleId, job.article_id), eq(kbIndex.revision, job.revision))))
      .catch((x) => this.log.warn(`artigo ${job.article_id}: ${(x as Error).message}`));
  }
}
