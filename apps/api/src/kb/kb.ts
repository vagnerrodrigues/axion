import { Body, Controller, ForbiddenException, Get, Injectable, Module, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { and, desc, eq, ilike, isNull, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { identities, kbArticles, serviceCategories, withContext, type Db, type Tx } from "@axion/db";
import { AuditService } from "../audit/audit.service.js";
import { AuthModule } from "../auth/auth.module.js";
import { mapDbError, notFound } from "../common/errors.js";
import { Ctx, STAFF, Tenant, TenantGuard, type Role, type TenantCtx } from "../common/tenant.guard.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { InjectDb } from "../db/db.module.js";

const uuid = new ParseUUIDPipe({ version: undefined });
/** Quem publica (ou mexe no que já está publicado) responde pelo que o cliente lê. Técnico escreve rascunho. */
export const PUBLISHERS: Role[] = ["admin", "manager", "coordinator"];

export const articleSchema = z.object({
  title: z.string().trim().min(3).max(200),
  body: z.string().trim().min(1).max(30_000),
  locale: z.enum(["pt-BR", "en", "es"]).default("pt-BR"),
  visibility: z.enum(["public", "internal"]).default("internal"),
  categoryId: z.uuid().nullable().optional(),
});
export const updateArticleSchema = z.object({
  title: articleSchema.shape.title.optional(), body: articleSchema.shape.body.optional(),
  locale: z.enum(["pt-BR", "en", "es"]).optional(), visibility: z.enum(["public", "internal"]).optional(),
  categoryId: z.uuid().nullable().optional(), status: z.enum(["draft", "published", "archived"]).optional(),
});
export const listArticlesSchema = z.object({
  status: z.enum(["draft", "published", "archived"]).optional(), q: z.string().trim().max(200).optional(),
});
export type ArticleInput = z.infer<typeof articleSchema>;
type UpdateArticle = z.infer<typeof updateArticleSchema>;
type ListArticles = z.infer<typeof listArticlesSchema>;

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
  constructor(@InjectDb() private readonly db: Db, private readonly audit: AuditService) {}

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
      }).from(kbArticles).leftJoin(serviceCategories, eq(serviceCategories.id, kbArticles.categoryId)).leftJoin(identities, eq(identities.id, kbArticles.authorId))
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
      id: cols.id, title: cols.title, body: cols.body, status: cols.status, visibility: cols.visibility, locale: cols.locale,
      categoryId: cols.categoryId, authorId: cols.authorId, publishedAt: cols.publishedAt, createdAt: cols.createdAt, updatedAt: cols.updatedAt,
    }).from(kbArticles).where(eq(kbArticles.id, id)).limit(1);
    if (!a) throw notFound("kb_article");
    return a;
  }

  create(ctx: TenantCtx, input: ArticleInput) {
    return this.tx(ctx, (tx) => this.createInTx(tx, ctx, input));
  }

  /** Todo artigo nasce rascunho, inclusive o escrito pela IA a partir de um chamado. */
  async createInTx(tx: Tx, ctx: TenantCtx, input: ArticleInput, from?: { ticketId: string; runId: string }) {
    const [row] = await tx.insert(kbArticles).values({ ...input, tenantId: ctx.tenantId, status: "draft", authorId: ctx.identityId }).returning({ id: kbArticles.id });
    await this.log(tx, ctx, "kb.article_created", row!.id, { title: input.title, ...from });
    return { id: row!.id };
  }

  update(ctx: TenantCtx, id: string, input: UpdateArticle) {
    return this.tx(ctx, async (tx) => {
      const [cur] = await tx.select({ status: kbArticles.status, publishedAt: kbArticles.publishedAt }).from(kbArticles).where(eq(kbArticles.id, id)).limit(1).for("update");
      if (!cur) throw notFound("kb_article");
      const status = input.status ?? cur.status;
      if ((cur.status !== "draft" || status !== "draft") && !PUBLISHERS.includes(ctx.role)) throw new ForbiddenException({ code: "publisher_required" });
      await tx.update(kbArticles).set({ ...input, publishedAt: status === "published" ? cur.publishedAt ?? new Date() : cur.publishedAt }).where(eq(kbArticles.id, id));
      await this.log(tx, ctx, "kb.article_updated", id, {
        fields: Object.keys(input), visibility: input.visibility, ...(status !== cur.status ? { status: { from: cur.status, to: status } } : {}),
      });
      return this.find(tx, id);
    });
  }

  /**
   * Artigos publicados que podem responder à pergunta. `client` = quem lê é o cliente: só o que foi liberado
   * para clientes e vale para a empresa dele.
   */
  search(ctx: TenantCtx, q: string, client?: { orgId: string | null }) {
    const terms = searchTerms(q);
    if (!terms.length) return Promise.resolve([]);
    const query = sql`to_tsquery('simple', ${terms.map((x) => `${x}:*`).join(" | ")})`;
    const audience: SQL | undefined = client && and(eq(kbArticles.visibility, "public"),
      client.orgId ? or(isNull(kbArticles.clientOrgId), eq(kbArticles.clientOrgId, client.orgId)) : isNull(kbArticles.clientOrgId));
    return this.tx(ctx, (tx) => tx.select({ id: kbArticles.id, title: kbArticles.title, body: kbArticles.body, visibility: kbArticles.visibility, updatedAt: kbArticles.updatedAt })
      .from(kbArticles).where(and(eq(kbArticles.status, "published"), audience, sql`${kbArticles.search} @@ ${query}`))
      .orderBy(sql`ts_rank(${kbArticles.search}, ${query}) DESC`, desc(kbArticles.updatedAt)).limit(5));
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

@Module({ imports: [AuthModule], controllers: [KbController], providers: [KbService, TenantGuard], exports: [KbService] })
export class KbModule {}
