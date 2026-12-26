import { createHash, randomUUID } from "node:crypto";
import { Worker } from "node:worker_threads";
import {
  BadRequestException, Body, ConflictException, Controller, Delete, Get, Headers, HttpCode, Injectable, Logger, Param, ParseIntPipe, ParseUUIDPipe,
  Patch, Post, Query, Req, type OnApplicationBootstrap, type OnApplicationShutdown,
} from "@nestjs/common";
import type { Request } from "express";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { clientOrgs, identities, kbArticles, kbDocuments, kbDocumentVersions, serviceCategories, withContext, type Db, type Tx } from "@axion/db";
import { AuditService } from "../audit/audit.service.js";
import { mapDbError, notFound } from "../common/errors.js";
import { Ctx, Tenant, type TenantCtx } from "../common/tenant.guard.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { InjectDb } from "../db/db.module.js";
import { readUpload } from "../desk/attachment-http.js";
import { AttachmentStore, MAX_ATTACHMENT_BYTES } from "../desk/attachment-store.js";
import { checkUrl, OutboundError, safeGet } from "../flow/safe-fetch.js";
import { fileType, type FileType } from "./extract.js";

const uuid = new ParseUUIDPipe({ version: undefined });
const blank = (v: string | undefined) => v || null;
const meta = {
  title: z.string().trim().min(3).max(200),
  collection: z.string().trim().max(80).transform(blank).nullable().optional(),
  categoryId: z.uuid().nullable().optional(),
  clientOrgId: z.uuid().nullable().optional(),
  visibility: z.enum(["public", "internal"]).optional(),
  locale: z.enum(["pt-BR", "en", "es"]).optional(),
  validUntil: z.iso.date().nullable().optional(),
};
const name = z.string().trim().min(1).max(200).transform((n) => n.replace(/[\u0000-\u001f\\/]/g, "_"));
export const uploadSchema = z.object({ ...meta, title: meta.title.optional(), name });
export const urlSchema = z.object({ ...meta, title: meta.title.optional(), url: z.string().trim().max(2000) });
export const documentPatchSchema = z.object({ ...meta, title: meta.title.optional() });
export const fileNameSchema = z.object({ name });
type Upload = z.infer<typeof uploadSchema>;
type FromUrl = z.infer<typeof urlSchema>;
type Patch_ = z.infer<typeof documentPatchSchema>;

const sha = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

/** Metadados informados pela pessoa; o que não veio fica como está. */
const chosen = (m: Partial<Patch_>) => Object.fromEntries(
  (["title", "collection", "categoryId", "clientOrgId", "visibility", "locale", "validUntil"] as const).filter((k) => m[k] !== undefined).map((k) => [k, m[k]]),
) as Partial<Patch_>;

@Injectable()
export class KbDocumentsService {
  constructor(@InjectDb() private readonly db: Db, private readonly audit: AuditService, private readonly store: AttachmentStore) {}

  private tx<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>) {
    return withContext(this.db, { tenantId: ctx.tenantId, identityId: ctx.identityId }, fn).catch(mapDbError);
  }
  private log(tx: Tx, ctx: TenantCtx, action: string, id: string, metadata?: Record<string, unknown>) {
    return this.audit.record(tx, { tenantId: ctx.tenantId, actorType: "user", actorId: ctx.identityId, action, targetType: "kb_document", targetId: id, metadata, ip: ctx.ip });
  }

  private rows(tx: Tx, id?: string) {
    return tx.select({
      id: kbDocuments.id, title: kbDocuments.title, source: kbDocuments.source, fileName: kbDocuments.fileName, url: kbDocuments.url,
      sizeBytes: kbDocuments.sizeBytes, status: kbDocuments.status, error: kbDocuments.error, truncated: kbDocuments.truncated,
      version: kbDocuments.version, publishedVersion: kbDocuments.publishedVersion, collection: kbDocuments.collection,
      categoryId: kbDocuments.categoryId, categoryName: serviceCategories.name, clientOrgId: kbDocuments.clientOrgId, clientName: clientOrgs.name,
      visibility: kbDocuments.visibility, locale: kbDocuments.locale, validUntil: kbDocuments.validUntil, articleId: kbDocuments.articleId,
      articleStatus: kbArticles.status, createdByName: identities.name, updatedAt: kbDocuments.updatedAt,
      expired: sql<boolean>`coalesce(${kbDocuments.validUntil} < current_date, false)`,
      chars: sql<number>`coalesce(length(${kbDocuments.content}), 0)::int`,
      duplicateOf: sql<string | null>`(SELECT o.title FROM kb_documents o WHERE o.tenant_id = ${kbDocuments.tenantId} AND o.id <> ${kbDocuments.id}
        AND o.content_sha256 = ${kbDocuments.contentSha256} ORDER BY o.created_at LIMIT 1)`,
    }).from(kbDocuments)
      .leftJoin(kbArticles, eq(kbArticles.id, kbDocuments.articleId))
      .leftJoin(serviceCategories, eq(serviceCategories.id, kbDocuments.categoryId))
      .leftJoin(clientOrgs, eq(clientOrgs.id, kbDocuments.clientOrgId))
      .leftJoin(identities, eq(identities.id, kbDocuments.createdBy))
      .where(id ? eq(kbDocuments.id, id) : undefined).orderBy(desc(kbDocuments.createdAt)).limit(300);
  }

  list(ctx: TenantCtx) {
    return this.tx(ctx, async (tx) => ({ items: await this.rows(tx), maxBytes: MAX_ATTACHMENT_BYTES }));
  }

  get(ctx: TenantCtx, id: string) {
    return this.tx(ctx, async (tx) => {
      const [row] = await this.rows(tx, id);
      if (!row) throw notFound("document");
      const [{ content } = { content: null }] = await tx.select({ content: kbDocuments.content }).from(kbDocuments).where(eq(kbDocuments.id, id));
      const versions = await tx.select({
        version: kbDocumentVersions.version, fileName: kbDocumentVersions.fileName, createdAt: kbDocumentVersions.createdAt, person: identities.name,
        chars: sql<number>`length(${kbDocumentVersions.content})::int`,
      }).from(kbDocumentVersions).leftJoin(identities, eq(identities.id, kbDocumentVersions.createdBy))
        .where(eq(kbDocumentVersions.documentId, id)).orderBy(desc(kbDocumentVersions.version)).limit(30);
      return { ...row, content, versions };
    });
  }

  private async lock(tx: Tx, id: string) {
    const [doc] = await tx.select().from(kbDocuments).where(eq(kbDocuments.id, id)).limit(1).for("update");
    if (!doc) throw notFound("document");
    return doc;
  }

  private checkFile(fileName: string, data: Buffer) {
    if (!data.length) throw new BadRequestException({ code: "empty_file" });
    if (!fileType(fileName, data)) throw new BadRequestException({ code: "unsupported_type" });
  }

  /** Mesmo arquivo já enviado: avisa qual é, em vez de criar outro. */
  private async assertNew(tx: Tx, ctx: TenantCtx, hash: string, except?: string) {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"kb_documents:" + ctx.tenantId}))`);
    const [same] = await tx.select({ id: kbDocuments.id, title: kbDocuments.title }).from(kbDocuments).where(eq(kbDocuments.sha256, hash)).limit(1);
    if (same && same.id !== except) throw new ConflictException({ code: "duplicate_document", id: same.id, title: same.title });
  }

  async upload(ctx: TenantCtx, input: Upload, data: Buffer) {
    this.checkFile(input.name, data);
    const id = randomUUID(), hash = sha(data);
    const key = `${ctx.tenantId}/documents/${id}/${randomUUID()}`;
    await this.store.put(key, data);
    try {
      return await this.tx(ctx, async (tx) => {
        await this.assertNew(tx, ctx, hash);
        const title = input.title ?? input.name.replace(/\.[a-z0-9]+$/i, "").padEnd(3, "_").slice(0, 200);
        await tx.insert(kbDocuments).values({ ...chosen(input), id, tenantId: ctx.tenantId, title, source: "file", fileName: input.name, storageKey: key, sha256: hash, sizeBytes: data.length, createdBy: ctx.identityId });
        await this.log(tx, ctx, "kb.document_uploaded", id, { title, fileName: input.name, sizeBytes: data.length });
        return { id };
      });
    } catch (e) {
      await this.store.remove(key);
      throw e;
    }
  }

  fromUrl(ctx: TenantCtx, input: FromUrl) {
    let url: URL;
    try { url = checkUrl(input.url); }
    catch (e) { throw new BadRequestException({ code: e instanceof OutboundError ? e.code : "invalid_url" }); }
    return this.tx(ctx, async (tx) => {
      const href = url.toString();
      const [same] = await tx.select({ id: kbDocuments.id, title: kbDocuments.title }).from(kbDocuments).where(eq(kbDocuments.url, href)).limit(1);
      if (same) throw new ConflictException({ code: "duplicate_document", id: same.id, title: same.title });
      const id = randomUUID();
      const title = input.title ?? (url.hostname + url.pathname).slice(0, 200);
      await tx.insert(kbDocuments).values({ ...chosen(input), id, tenantId: ctx.tenantId, title, source: "url", url: href, createdBy: ctx.identityId });
      await this.log(tx, ctx, "kb.document_uploaded", id, { title, url: href });
      return { id };
    });
  }

  /** Arquivo novo para o mesmo documento: o publicado continua valendo até alguém publicar a versão nova. */
  async newFile(ctx: TenantCtx, id: string, fileName: string, data: Buffer) {
    this.checkFile(fileName, data);
    const hash = sha(data), key = `${ctx.tenantId}/documents/${id}/${randomUUID()}`;
    await this.store.put(key, data);
    let old: string | null = null;
    try {
      await this.tx(ctx, async (tx) => {
        const doc = await this.lock(tx, id);
        if (doc.source !== "file") throw new BadRequestException({ code: "not_a_file" });
        await this.assertNew(tx, ctx, hash, id);
        old = doc.storageKey;
        await tx.update(kbDocuments).set({ fileName, storageKey: key, sha256: hash, sizeBytes: data.length, ...requeued() }).where(eq(kbDocuments.id, id));
        await this.log(tx, ctx, "kb.document_replaced", id, { fileName, sizeBytes: data.length });
      });
    } catch (e) {
      await this.store.remove(key);
      throw e;
    }
    if (old) await this.store.remove(old);
  }

  /** Endereço: busca de novo. Falha de extração: tenta de novo. */
  refresh(ctx: TenantCtx, id: string) {
    return this.tx(ctx, async (tx) => {
      const doc = await this.lock(tx, id);
      if (doc.source === "file" && doc.status !== "failed") throw new ConflictException({ code: "nothing_to_refresh" });
      await tx.update(kbDocuments).set(requeued()).where(eq(kbDocuments.id, id));
      await this.log(tx, ctx, "kb.document_refreshed", id);
    });
  }

  update(ctx: TenantCtx, id: string, patch: Patch_) {
    return this.tx(ctx, async (tx) => {
      const doc = await this.lock(tx, id);
      const values = chosen(patch);
      if (!Object.keys(values).length) return;
      await tx.update(kbDocuments).set(values).where(eq(kbDocuments.id, id));
      // Publicado: público, validade e classificação mudam na hora (o texto só muda ao publicar).
      if (doc.articleId) await tx.update(kbArticles).set(values).where(eq(kbArticles.id, doc.articleId));
      await this.log(tx, ctx, "kb.document_updated", id, { fields: Object.keys(values), visibility: patch.visibility });
    });
  }

  /** Só daqui o texto passa a ser lido pela IA (e pelo cliente, se o público for esse). */
  publish(ctx: TenantCtx, id: string) {
    return this.tx(ctx, async (tx) => {
      const doc = await this.lock(tx, id);
      if (doc.status !== "ready" || !doc.content) throw new ConflictException({ code: "not_ready" });
      const values = {
        title: doc.title, body: doc.content, notes: doc.content, locale: doc.locale, visibility: doc.visibility, categoryId: doc.categoryId,
        clientOrgId: doc.clientOrgId, validUntil: doc.validUntil, status: "published" as const, publishedAt: new Date(),
      };
      let articleId = doc.articleId;
      if (articleId) await tx.update(kbArticles).set(values).where(eq(kbArticles.id, articleId));
      else [{ id: articleId }] = await tx.insert(kbArticles).values({ ...values, tenantId: ctx.tenantId, authorId: ctx.identityId }).returning({ id: kbArticles.id }) as [{ id: string }];
      await tx.update(kbDocuments).set({ articleId, publishedVersion: doc.version }).where(eq(kbDocuments.id, id));
      await this.log(tx, ctx, "kb.document_published", id, { version: doc.version, articleId, visibility: doc.visibility });
    });
  }

  unpublish(ctx: TenantCtx, id: string) {
    return this.tx(ctx, async (tx) => {
      const doc = await this.lock(tx, id);
      if (!doc.articleId) throw new ConflictException({ code: "not_published" });
      await tx.update(kbArticles).set({ status: "archived" }).where(eq(kbArticles.id, doc.articleId));
      await this.log(tx, ctx, "kb.document_unpublished", id);
    });
  }

  /** O texto de uma versão antiga volta como versão nova; publicar continua sendo um passo à parte. */
  restore(ctx: TenantCtx, id: string, version: number) {
    return this.tx(ctx, async (tx) => {
      const doc = await this.lock(tx, id);
      const [old] = await tx.select().from(kbDocumentVersions).where(and(eq(kbDocumentVersions.documentId, id), eq(kbDocumentVersions.version, version))).limit(1);
      if (!old) throw notFound("version");
      const next = doc.version + 1;
      await tx.insert(kbDocumentVersions).values({ tenantId: ctx.tenantId, documentId: id, version: next, fileName: old.fileName, content: old.content, createdBy: ctx.identityId });
      // Revisão nova: uma extração em andamento não grava por cima do que foi restaurado.
      await tx.update(kbDocuments).set({ version: next, content: old.content, contentSha256: sha(old.content), status: "ready", error: null, revision: randomUUID() }).where(eq(kbDocuments.id, id));
      await this.log(tx, ctx, "kb.document_restored", id, { from: version, version: next });
    });
  }

  async remove(ctx: TenantCtx, id: string) {
    const key = await this.tx(ctx, async (tx) => {
      const doc = await this.lock(tx, id);
      await tx.delete(kbDocuments).where(eq(kbDocuments.id, id));
      if (doc.articleId) await tx.delete(kbArticles).where(eq(kbArticles.id, doc.articleId));
      await this.log(tx, ctx, "kb.document_deleted", id, { title: doc.title, versions: doc.version });
      return doc.storageKey;
    });
    if (key) await this.store.remove(key);
  }
}

const requeued = () => ({ status: "queued" as const, error: null, attempts: 0, runAfter: new Date(), revision: randomUUID() });

interface Job { tenant_id: string; id: string; revision: string; attempts: number }

const POLL_MS = 3_000;
const MAX_ATTEMPTS = 3;
const EXTRACT_TIMEOUT_MS = 90_000;
const MIME: Record<string, FileType> = { "application/pdf": "pdf", "text/html": "html", "application/xhtml+xml": "html", "text/plain": "txt", "text/csv": "csv", "text/markdown": "md" };

/** Extração em outra thread, com teto de memória e de tempo: um arquivo ruim não derruba a API. */
export function extractInWorker(type: FileType, data: Buffer): Promise<{ text: string; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./extract.worker.js", import.meta.url), { workerData: { type, data }, resourceLimits: { maxOldGenerationSizeMb: 256 } });
    const timer = setTimeout(() => { void worker.terminate(); reject(new Error("timeout")); }, EXTRACT_TIMEOUT_MS);
    const done = () => { clearTimeout(timer); void worker.terminate(); };
    worker.once("message", (m: { text: string; truncated: boolean } | { error: string }) => { done(); if ("error" in m) reject(new Permanent(m.error)); else resolve(m); });
    worker.once("error", () => { done(); reject(new Permanent("too_large")); });
    worker.once("exit", (code) => { clearTimeout(timer); if (code) reject(new Permanent("too_large")); });
  });
}
/** Erro que tentar de novo não resolve. */
class Permanent extends Error {}

/** Processa um documento por vez, dentro da API. DOC_WORKER=off desliga (testes chamam runOnce). */
@Injectable()
export class KbDocumentWorker implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger("KbDocumentWorker");
  private timer?: NodeJS.Timeout;
  private stopped = false;
  constructor(@InjectDb() private readonly db: Db, private readonly store: AttachmentStore) {}

  onApplicationBootstrap() { if (process.env.DOC_WORKER !== "off") this.schedule(POLL_MS); }
  onApplicationShutdown() { this.stopped = true; clearTimeout(this.timer); }

  private schedule(ms: number) {
    if (this.stopped) return;
    this.timer = setTimeout(async () => {
      let n = 0;
      try { n = await this.runOnce(); } catch (e) { this.log.warn(`fila de documentos: ${(e as Error).message}`); }
      this.schedule(n ? 100 : POLL_MS);
    }, ms);
    this.timer.unref();
  }

  async runOnce(): Promise<number> {
    const [job] = (await withContext(this.db, {}, (tx) => tx.execute(sql`SELECT * FROM kb_document_claim()`))) as unknown as Job[];
    if (!job) return 0;
    await this.process(job).catch((e) => this.fail(job, e as Error));
    return 1;
  }

  private mine(job: Job) { return and(eq(kbDocuments.id, job.id), eq(kbDocuments.revision, job.revision)); }

  private async process(job: Job) {
    const ctx = { tenantId: job.tenant_id };
    // Documento que derrubou o processo nas tentativas anteriores não entra em laço.
    if (job.attempts > MAX_ATTEMPTS) throw new Permanent("too_large");
    const [doc] = await withContext(this.db, ctx, (tx) => tx.select().from(kbDocuments).where(this.mine(job)));
    if (!doc) return;
    let data: Buffer, type: FileType | null, size = doc.sizeBytes;
    if (doc.source === "url") {
      const page = await safeGet(doc.url!, MAX_ATTACHMENT_BYTES).catch((e) => { throw e instanceof OutboundError && !e.retryable ? new Permanent(e.code) : e; });
      data = page.data;
      size = data.length;
      type = MIME[page.contentType.split(";")[0]!.trim().toLowerCase()] ?? null;
    } else {
      data = await this.store.get(doc.storageKey!);
      type = fileType(doc.fileName!, data);
    }
    if (!type) throw new Permanent("unsupported_type");
    const { text, truncated } = await extractInWorker(type, data);
    const hash = sha(text);
    await withContext(this.db, ctx, async (tx) => {
      const [current] = await tx.select().from(kbDocuments).where(this.mine(job)).for("update");
      if (!current) return; // trocado enquanto extraía: a fila já tem o novo
      const changed = current.contentSha256 !== hash;
      const version = changed ? current.version + 1 : current.version;
      if (changed) await tx.insert(kbDocumentVersions).values({ tenantId: job.tenant_id, documentId: job.id, version, fileName: current.fileName, content: text, createdBy: current.createdBy });
      await tx.update(kbDocuments).set({ status: "ready", error: null, content: text, contentSha256: hash, truncated, version, sizeBytes: size }).where(eq(kbDocuments.id, job.id));
    });
  }

  private fail(job: Job, e: Error) {
    const final = e instanceof Permanent || job.attempts >= MAX_ATTEMPTS;
    this.log.warn(`documento ${job.id}: ${e.message}`);
    return withContext(this.db, { tenantId: job.tenant_id }, (tx) => tx.update(kbDocuments)
      .set({ status: final ? "failed" : "queued", error: e.message.slice(0, 200), runAfter: new Date(Date.now() + 30_000 * job.attempts) }).where(this.mine(job)))
      .catch((x) => this.log.warn(`documento ${job.id}: ${(x as Error).message}`));
  }
}

@Controller("kb/documents")
@Tenant("admin", "manager", "coordinator")
export class KbDocumentsController {
  constructor(private readonly svc: KbDocumentsService) {}
  @Get() list(@Ctx() c: TenantCtx) { return this.svc.list(c); }
  /** Corpo bruto (application/octet-stream), nome em ?name=. */
  @Post("upload")
  upload(@Ctx() c: TenantCtx, @Query(new ZodPipe(uploadSchema)) q: Upload, @Headers("x-file-type") type: string | undefined, @Req() req: Request) {
    return this.svc.upload(c, q, readUpload(req, type).data);
  }
  @Post("url") url(@Ctx() c: TenantCtx, @Body(new ZodPipe(urlSchema)) b: FromUrl) { return this.svc.fromUrl(c, b); }
  @Get(":id") get(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.get(c, id); }
  @Patch(":id") @HttpCode(204) update(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(documentPatchSchema)) b: Patch_) { return this.svc.update(c, id, b); }
  @Post(":id/file") @HttpCode(204)
  file(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Query(new ZodPipe(fileNameSchema)) q: { name: string }, @Headers("x-file-type") type: string | undefined, @Req() req: Request) {
    return this.svc.newFile(c, id, q.name, readUpload(req, type).data);
  }
  @Post(":id/refresh") @HttpCode(204) refresh(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.refresh(c, id); }
  @Post(":id/publish") @HttpCode(204) publish(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.publish(c, id); }
  @Post(":id/unpublish") @HttpCode(204) unpublish(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.unpublish(c, id); }
  @Post(":id/versions/:version/restore") @HttpCode(204)
  restore(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Param("version", ParseIntPipe) version: number) { return this.svc.restore(c, id, version); }
  @Delete(":id") @HttpCode(204) remove(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.remove(c, id); }
}
