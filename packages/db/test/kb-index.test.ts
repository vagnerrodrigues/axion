import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, kbArticles, kbIndex, tenants, withContext } from "../src/index.js";
import { APP_URL, OWNER_URL } from "./env.js";

const { db, close } = createDb(APP_URL, { max: 2 });
const owner = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
const A = randomUUID(), B = randomUUID();
let articleA = "";
beforeAll(async () => {
  for (const id of [A, B]) await withContext(db, { tenantId: id }, (tx) => tx.insert(tenants).values({ id, name: "Tenant", slug: `k-${id}` }));
  const [a] = await withContext(db, { tenantId: A }, (tx) => tx.insert(kbArticles).values({ tenantId: A, title: "Artigo A", body: "x", status: "published" }).returning());
  articleA = a!.id;
});
afterAll(async () => { await owner`DELETE FROM tenants WHERE id IN (${A}, ${B})`; await close(); await owner.end(); });

describe("kb_index", () => {
  it("fila isolada por organização", async () => {
    expect(await withContext(db, { tenantId: A }, (tx) => tx.select().from(kbIndex))).toHaveLength(1);
    expect(await withContext(db, { tenantId: B }, (tx) => tx.select().from(kbIndex))).toEqual([]);
    expect(await withContext(db, {}, (tx) => tx.select().from(kbIndex))).toEqual([]);
    const changed = await withContext(db, { tenantId: B }, (tx) => tx.update(kbIndex).set({ error: "x" }).where(eq(kbIndex.articleId, articleA)).returning());
    expect(changed).toEqual([]);
    await expect(withContext(db, { tenantId: B }, (tx) => tx.insert(kbIndex).values({ tenantId: A, articleId: articleA }))).rejects.toThrow();
    // FK composta: nem com o próprio tenant_id dá para apontar para artigo de outra organização.
    await expect(withContext(db, { tenantId: B }, (tx) => tx.insert(kbIndex).values({ tenantId: B, articleId: articleA }))).rejects.toThrow();
  });

  it("rascunho não entra na fila; arquivar tira", async () => {
    const rows = (id: string) => withContext(db, { tenantId: A }, (tx) => tx.select().from(kbIndex).where(eq(kbIndex.articleId, id)));
    const [d] = await withContext(db, { tenantId: A }, (tx) => tx.insert(kbArticles).values({ tenantId: A, title: "Rascunho", body: "x" }).returning());
    expect(await rows(d!.id)).toEqual([]);
    const set = (status: "published" | "archived") => withContext(db, { tenantId: A }, (tx) => tx.update(kbArticles).set({ status }).where(eq(kbArticles.id, d!.id)));
    await set("published");
    expect(await rows(d!.id)).toHaveLength(1);
    await set("archived");
    expect(await rows(d!.id)).toEqual([]);
  });

  it("a reserva devolve só ids e não entrega o mesmo artigo duas vezes", async () => {
    const claim = async () => (await withContext(db, {}, (tx) => tx.execute(sql`SELECT * FROM kb_index_claim(20)`))) as unknown as Record<string, unknown>[];
    const first = await claim();
    expect(Object.keys(first[0]!).sort()).toEqual(["article_id", "attempts", "revision", "tenant_id"]);
    const again = await claim();
    const keys = new Set(first.map((r) => r.article_id));
    expect(again.some((r) => keys.has(r.article_id))).toBe(false);
  });
});
