import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { aiExamples, aiExampleVersions, createDb, kbDocuments, kbDocumentVersions, tenants, withContext } from "../src/index.js";
import { APP_URL, OWNER_URL } from "./env.js";

const { db, close } = createDb(APP_URL, { max: 2 });
const owner = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
const A = randomUUID(), B = randomUUID();
let docA = "", exampleA = "";
beforeAll(async () => {
  for (const id of [A, B]) await withContext(db, { tenantId: id }, (tx) => tx.insert(tenants).values({ id, name: "Tenant", slug: `kd-${id}` }));
  await withContext(db, { tenantId: A }, async (tx) => {
    const [d] = await tx.insert(kbDocuments).values({ tenantId: A, title: "Manual", source: "file" }).returning();
    docA = d!.id;
    await tx.insert(kbDocumentVersions).values({ tenantId: A, documentId: docA, version: 1, content: "x" });
    const [e] = await tx.insert(aiExamples).values({ tenantId: A, name: "Ex", question: "q?", expectedAnswer: "r" }).returning();
    exampleA = e!.id;
    await tx.insert(aiExampleVersions).values({ tenantId: A, exampleId: exampleA, version: 1, data: {} });
  });
});
afterAll(async () => { await owner`DELETE FROM tenants WHERE id IN (${A}, ${B})`; await close(); await owner.end(); });

describe("documentos e exemplos (0051)", () => {
  it("isolados por organização; versão é só de acréscimo", async () => {
    for (const table of [kbDocuments, kbDocumentVersions, aiExamples, aiExampleVersions]) {
      expect(await withContext(db, { tenantId: A }, (tx) => tx.select().from(table))).toHaveLength(1);
      expect(await withContext(db, { tenantId: B }, (tx) => tx.select().from(table))).toEqual([]);
      expect(await withContext(db, {}, (tx) => tx.select().from(table))).toEqual([]);
    }
    expect(await withContext(db, { tenantId: B }, (tx) => tx.update(kbDocuments).set({ title: "x" }).where(eq(kbDocuments.id, docA)).returning())).toEqual([]);
    expect(await withContext(db, { tenantId: B }, (tx) => tx.delete(aiExamples).where(eq(aiExamples.id, exampleA)).returning())).toEqual([]);
    // FK composta: nem com o próprio tenant_id dá para pendurar versão no registro de outra organização.
    await expect(withContext(db, { tenantId: B }, (tx) => tx.insert(kbDocumentVersions).values({ tenantId: B, documentId: docA, version: 2, content: "x" }))).rejects.toThrow();
    await expect(withContext(db, { tenantId: B }, (tx) => tx.insert(aiExampleVersions).values({ tenantId: B, exampleId: exampleA, version: 2, data: {} }))).rejects.toThrow();
    await expect(withContext(db, { tenantId: A }, (tx) => tx.delete(kbDocumentVersions))).rejects.toThrow();
    await expect(withContext(db, { tenantId: A }, (tx) => tx.update(aiExampleVersions).set({ version: 9 }))).rejects.toThrow();
  });

  it("a reserva devolve só ids e não entrega o mesmo documento duas vezes", async () => {
    const claim = async () => (await withContext(db, {}, (tx) => tx.execute(sql`SELECT * FROM kb_document_claim()`))) as unknown as Record<string, unknown>[];
    const first = await claim();
    expect(Object.keys(first[0]!).sort()).toEqual(["attempts", "id", "revision", "tenant_id"]);
    expect((await claim()).some((r) => r.id === first[0]!.id)).toBe(false);
  });
});
