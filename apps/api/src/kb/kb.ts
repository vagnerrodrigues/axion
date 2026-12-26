import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Injectable, Module, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { identities, kbArticles, kbChunks, kbDocuments, kbIndex, serviceCategories, withContext, type Db, type Tx } from "@axion/db";
import { AuditService } from "../audit/audit.service.js";
import { AuthModule } from "../auth/auth.module.js";
import { mapDbError, notFound } from "../common/errors.js";
import { Ctx, STAFF, Tenant, TenantGuard, type Role, type TenantCtx } from "../common/tenant.guard.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { InjectDb } from "../db/db.module.js";
import { AttachmentStore } from "../desk/attachment-store.js";
import { KbDocumentsController, KbDocumentsService, KbDocumentWorker } from "./documents.js";
import { Embeddings } from "./embeddings.js";
import { KbIndexer } from "./kb.indexer.js";
import { pickRelevant } from "./relevance.js";
import { composeBody, SECTIONS } from "./sections.js";

const uuid = new ParseUUIDPipe({ version: undefined });
/** Quem publica (ou mexe no que já está publicado) responde pelo que o cliente lê. Técnico escreve rascunho. */
export const PUBLISHERS: Role[] = ["admin", "manager", "coordinator"];

/** Campo vazio é gravado como null. Pelo menos um precisa ter texto (400 content_required). */
const section = (max: number) => z.string().trim().max(max).nullable().transform((v) => v || null).optional();
const sectionShape = { symptom: section(5_000), cause: section(5_000), solution: section(10_000), steps: section(10_000), notes: section(30_000) };

/** O que o cliente pode ler: publicado, liberado para clientes e que vale para a empresa dele (ou para todas). */
export const stillValid = or(isNull(kbArticles.validUntil), sql`${kbArticles.validUntil} >= current_date`)!;

export const clientArticles = (orgId: string | null) => and(eq(kbArticles.status, "published"), stillValid, eq(kbArticles.visibility, "public"),
  orgId ? or(isNull(kbArticles.clientOrgId), eq(kbArticles.clientOrgId, orgId)) : isNull(kbArticles.clientOrgId))!;

export const articleSchema = z.object({
  title: z.string().trim().min(3).max(200),
  ...sectionShape,
  locale: z.enum(["pt-BR", "en", "es"]).default("pt-BR"),
  visibility: z.enum(["public", "internal"]).default("internal"),
  categoryId: z.uuid().nullable().optional(),
});
export const updateArticleSchema = z.object({
  title: articleSchema.shape.title.optional(), ...sectionShape,
  locale: z.enum(["pt-BR", "en", "es"]).optional(), visibility: z.enum(["public", "internal"]).optional(),
  categoryId: z.uuid().nullable().optional(), status: z.enum(["draft", "published", "archived"]).optional(),
});
export const listArticlesSchema = z.object({
  status: z.enum(["draft", "published", "archived"]).optional(), q: z.string().trim().max(200).optional(),
});
export const searchSchema = z.object({ q: z.string().trim().min(3).max(300), audience: z.enum(["team", "client"]).default("team") });
export type ArticleInput = z.infer<typeof articleSchema>;
type UpdateArticle = z.infer<typeof updateArticleSchema>;
type ListArticles = z.infer<typeof listArticlesSchema>;
type SearchQuery = z.infer<typeof searchSchema>;

export interface KbHit {
  id: string; title: string; visibility: "public" | "internal"; updatedAt: Date;
  /** Artigo inteiro; se for longo, só os trechos mais próximos da pergunta (partial). */
  body: string; partial: boolean;
  /** Semelhança de sentido com a pergunta (0 a 1). null = achado só pelas palavras. */
  similarity: number | null;
  /** Trecho mais próximo da pergunta. */
  passage: string | null;
}

const MAX_HITS = 5, CANDIDATES = 10;
/** Limite de texto por artigo entregue à IA. */
const MAX_BODY = 5000;
const PASSAGES = 3;
/** Fusão por posição (RRF): soma 1/(K + posição) de cada busca. Não depende de comparar notas de escalas diferentes. */
const RRF_K = 60;

/** Palavras que aparecem em qualquer texto e só trariam artigo sem relação. */
const STOP = new Set(("com como para por que uma uns umas não nao mais meu minha está esta estou isso esse essa sem dos das nos nas foi ser tem ter preciso quero gostaria novo nova novos novas parou funciona funcionar funcionando quando onde " +
  "the and for not with this that from have has are was can when where how what los las una con del por qué cómo está esto eso sin fue ser hay need want new stopped working necesito quiero nuevo nueva").split(" "));

/** Consulta de busca: qualquer palavra relevante vale, pelo começo dela (o índice é 'simple', sem radicais). */
export function searchTerms(q: string): string[] {
  const words = (q.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((w) => !STOP.has(w));
  return [...new Set(words.map((w) => (/^\d+$/.test(w) ? w : w.slice(0, Math.max(4, w.length - 2)))))].slice(0, 15);
}

@Injectable()
export class KbService {
  constructor(@InjectDb() private readonly db: Db, private readonly audit: AuditService, private readonly embeddings: Embeddings) {}

  private tx<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>) {
    return withContext(this.db, { tenantId: ctx.tenantId, identityId: ctx.identityId }, fn).catch(mapDbError);
  }
  private log(tx: Tx, ctx: TenantCtx, action: string, id: string, metadata: Record<string, unknown>) {
    return this.audit.record(tx, { tenantId: ctx.tenantId, actorType: "user", actorId: ctx.identityId, action, targetType: "kb_article", targetId: id, metadata, ip: ctx.ip });
  }

  list(ctx: TenantCtx, f: ListArticles) {
    return this.tx(ctx, (tx) => {
      const like = f.q ? `%${f.q.replace(/[\\%_]/g, "\\$&")}%` : null;
      return tx.select({
        id: kbArticles.id, title: kbArticles.title, status: kbArticles.status, visibility: kbArticles.visibility, locale: kbArticles.locale,
        categoryName: serviceCategories.name, authorName: identities.name, updatedAt: kbArticles.updatedAt,
        // null = não se aplica: artigo fora do ar ou busca por sentido desligada.
        index: this.embeddings.enabled
          ? sql<"indexed" | "queued" | "retrying" | null>`CASE WHEN ${kbIndex.status} = 'indexed' THEN 'indexed' WHEN ${kbIndex.error} IS NOT NULL THEN 'retrying' WHEN ${kbIndex.status} IS NOT NULL THEN 'queued' END`
          : sql<null>`NULL`,
      }).from(kbArticles).leftJoin(kbIndex, eq(kbIndex.articleId, kbArticles.id)).leftJoin(serviceCategories, eq(serviceCategories.id, kbArticles.categoryId)).leftJoin(identities, eq(identities.id, kbArticles.authorId))
        .where(and(f.status ? eq(kbArticles.status, f.status) : undefined, like ? or(ilike(kbArticles.title, like), ilike(kbArticles.body, like)) : undefined))
        .orderBy(desc(kbArticles.updatedAt)).limit(200);
    });
  }

  get(ctx: TenantCtx, id: string) {
    return this.tx(ctx, (tx) => this.find(tx, id));
  }

  private async find(tx: Tx, id: string) {
    const { search: _s, ...cols } = kbArticles;
    const [a] = await tx.select({
      id: cols.id, title: cols.title, body: cols.body, symptom: cols.symptom, cause: cols.cause, solution: cols.solution, steps: cols.steps, notes: cols.notes, status: cols.status, visibility: cols.visibility, locale: cols.locale,
      categoryId: cols.categoryId, authorId: cols.authorId, publishedAt: cols.publishedAt, createdAt: cols.createdAt, updatedAt: cols.updatedAt,
    }).from(kbArticles).where(eq(kbArticles.id, id)).limit(1);
    if (!a) throw notFound("kb_article");
    const [doc] = await tx.select({ id: kbDocuments.id }).from(kbDocuments).where(eq(kbDocuments.articleId, id)).limit(1);
    // Artigo gravado sem campos (carga direta no banco): o texto aparece nas informações adicionais.
    return { ...a, ...(SECTIONS.some((k) => a[k]) ? {} : { notes: a.body }), documentId: doc?.id ?? null };
  }

  create(ctx: TenantCtx, input: ArticleInput) {
    return this.tx(ctx, (tx) => this.createInTx(tx, ctx, input));
  }

  /** Todo artigo nasce rascunho, inclusive o escrito pela IA a partir de um chamado. */
  async createInTx(tx: Tx, ctx: TenantCtx, input: ArticleInput, from?: { ticketId: string; runId: string }) {
    const body = composeBody(input, input.locale);
    if (!body) throw new BadRequestException({ code: "content_required" });
    const [row] = await tx.insert(kbArticles).values({ ...input, body, tenantId: ctx.tenantId, status: "draft", authorId: ctx.identityId }).returning({ id: kbArticles.id });
    await this.log(tx, ctx, "kb.article_created", row!.id, { title: input.title, ...from });
    return { id: row!.id };
  }

  update(ctx: TenantCtx, id: string, input: UpdateArticle) {
    return this.tx(ctx, async (tx) => {
      const [locked] = await tx.select({ id: kbArticles.id }).from(kbArticles).where(eq(kbArticles.id, id)).limit(1).for("update");
      if (!locked) throw notFound("kb_article");
      const cur = await this.find(tx, id);
      // Texto que veio de documento muda pelo documento (versões e nova publicação), não por aqui.
      if (cur.documentId) throw new ConflictException({ code: "managed_by_document", documentId: cur.documentId });
      const status = input.status ?? cur.status;
      if ((cur.status !== "draft" || status !== "draft") && !PUBLISHERS.includes(ctx.role)) throw new ForbiddenException({ code: "publisher_required" });
      const sections = Object.fromEntries(SECTIONS.map((k) => [k, input[k] === undefined ? cur[k] : input[k]]));
      const body = composeBody(sections, input.locale ?? cur.locale);
      if (!body) throw new BadRequestException({ code: "content_required" });
      await tx.update(kbArticles).set({ ...input, ...sections, body, publishedAt: status === "published" ? cur.publishedAt ?? new Date() : cur.publishedAt }).where(eq(kbArticles.id, id));
      await this.log(tx, ctx, "kb.article_updated", id, {
        fields: Object.keys(input), visibility: input.visibility, ...(status !== cur.status ? { status: { from: cur.status, to: status } } : {}),
      });
      return this.find(tx, id);
    });
  }

  /**
   * Artigos publicados que podem responder à pergunta, por sentido e por palavras. `client` = quem lê é o cliente:
   * só o que foi liberado para clientes e vale para a empresa dele. A regra entra nas duas buscas.
   */
  async search(ctx: TenantCtx, q: string, client?: { orgId: string | null }, limit = MAX_HITS): Promise<KbHit[]> {
    const vector = await this.embeddings.query(q); // fora da transação: não segura conexão enquanto o modelo responde
    const terms = searchTerms(q);
    if (!vector && !terms.length) return [];
    const allowed = client ? clientArticles(client.orgId) : and(eq(kbArticles.status, "published"), stillValid)!;
    return this.tx(ctx, async (tx) => {
      const query = sql`to_tsquery('simple', ${terms.map((x) => `${x}:*`).join(" | ")})`;
      const byWords = terms.length ? await tx.select({ id: kbArticles.id }).from(kbArticles)
        .where(and(allowed, sql`${kbArticles.search} @@ ${query}`))
        .orderBy(sql`ts_rank(${kbArticles.search}, ${query}) DESC`, desc(kbArticles.updatedAt)).limit(CANDIDATES) : [];
      const byMeaning = vector ? await this.nearest(tx, vector, allowed) : [];

      const score = new Map<string, number>();
      for (const list of [byWords, byMeaning]) list.forEach((h, i) => score.set(h.id, (score.get(h.id) ?? 0) + 1 / (RRF_K + i + 1)));
      const ids = [...score].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([id]) => id);
      if (!ids.length) return [];
      const rows = await tx.select({ id: kbArticles.id, title: kbArticles.title, body: kbArticles.body, visibility: kbArticles.visibility, updatedAt: kbArticles.updatedAt })
        .from(kbArticles).where(inArray(kbArticles.id, ids));
      const long = rows.filter((r) => r.body.length > MAX_BODY).map((r) => r.id);
      const passages = vector && long.length ? await this.passages(tx, vector, long) : new Map<string, string>();
      return ids.flatMap((id) => {
        const r = rows.find((x) => x.id === id);
        if (!r) return [];
        const near = byMeaning.find((x) => x.id === id);
        return [{ ...r, body: passages.get(id) ?? r.body.slice(0, MAX_BODY), partial: r.body.length > MAX_BODY,
          similarity: near ? Math.round(near.similarity * 100) / 100 : null, passage: near?.passage ?? null }];
      });
    });
  }

  /** Só os artigos que tratam mesmo da pergunta: é o que a IA recebe. */
  async answers(ctx: TenantCtx, q: string, client?: { orgId: string | null }): Promise<KbHit[]> {
    return pickRelevant(q, await this.search(ctx, q, client, CANDIDATES));
  }

  private distance(vector: number[]) { return sql<number>`${kbChunks.embedding} <=> ${JSON.stringify(vector)}::vector`; }

  /**
   * Melhor trecho de cada artigo permitido. Compara com todos os trechos da organização (sem o índice HNSW): o índice
   * é global e aplicaria o filtro de organização e público só depois de escolher os vizinhos, deixando resposta de fora.
   */
  private async nearest(tx: Tx, vector: number[], allowed: SQL | undefined) {
    const d = this.distance(vector);
    const best = tx.selectDistinctOn([kbChunks.articleId], { id: kbChunks.articleId, passage: kbChunks.content, distance: d.as("distance") })
      .from(kbChunks).innerJoin(kbArticles, eq(kbArticles.id, kbChunks.articleId))
      .where(and(eq(kbChunks.embeddingModel, this.embeddings.model), allowed)).orderBy(kbChunks.articleId, d).as("best");
    const rows = await tx.select().from(best).where(sql`${best.distance} <= ${1 - this.embeddings.minScore}`).orderBy(asc(best.distance)).limit(CANDIDATES);
    return rows.map((r) => ({ id: r.id, passage: r.passage, similarity: 1 - Number(r.distance) }));
  }

  /** Artigo longo: os trechos mais próximos da pergunta, na ordem do texto. */
  private async passages(tx: Tx, vector: number[], ids: string[]) {
    const out = new Map<string, string>();
    for (const id of ids) {
      const rows = await tx.select({ i: kbChunks.chunkIndex, content: kbChunks.content }).from(kbChunks)
        .where(and(eq(kbChunks.articleId, id), eq(kbChunks.embeddingModel, this.embeddings.model))).orderBy(this.distance(vector)).limit(PASSAGES);
      if (rows.length) out.set(id, rows.sort((a, b) => a.i - b.i).map((r) => r.content).join("\n[...]\n"));
    }
    return out;
  }

  /** Teste da busca na tela: o mesmo resultado que a IA recebe. Cliente = sem empresa definida, só o que vale para todas. */
  async preview(ctx: TenantCtx, { q, audience }: SearchQuery) {
    const hits = await this.search(ctx, q, audience === "client" ? { orgId: null } : undefined);
    return {
      semantic: this.embeddings.enabled,
      items: hits.map((h) => ({ id: h.id, title: h.title, visibility: h.visibility, similarity: h.similarity, passage: (h.passage ?? h.body).slice(0, 400) })),
    };
  }
}

@Controller("kb/articles")
@Tenant(...STAFF)
export class KbController {
  constructor(private readonly svc: KbService) {}
  @Get() list(@Ctx() c: TenantCtx, @Query(new ZodPipe(listArticlesSchema)) q: ListArticles) { return this.svc.list(c, q); }
  @Post() create(@Ctx() c: TenantCtx, @Body(new ZodPipe(articleSchema)) b: ArticleInput) { return this.svc.create(c, b); }
  @Get(":id") get(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.get(c, id); }
  @Patch(":id") update(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(updateArticleSchema)) b: UpdateArticle) { return this.svc.update(c, id, b); }
}

@Controller("kb/search")
@Tenant(...STAFF)
export class KbSearchController {
  constructor(private readonly svc: KbService) {}
  @Get() search(@Ctx() c: TenantCtx, @Query(new ZodPipe(searchSchema)) q: SearchQuery) { return this.svc.preview(c, q); }
}

@Module({ imports: [AuthModule], controllers: [KbController, KbSearchController, KbDocumentsController],
  providers: [KbService, KbIndexer, KbDocumentsService, KbDocumentWorker, AttachmentStore, Embeddings, TenantGuard], exports: [KbService, KbDocumentsService, Embeddings] })
export class KbModule {}
