import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clientOrgs, createDb, signDocuments, signEvents, signSigners, tenants, withContext } from "../src/index.js";
import { APP_URL, OWNER_URL } from "./env.js";

const { db, close } = createDb(APP_URL, { max: 2 });
const owner = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
const A = randomUUID(), B = randomUUID();
const token = randomUUID(), verify = randomUUID();
let docA = "", clientA = "";
const doc = (tenantId: string, extra: object = {}) => ({
  tenantId, title: "t", fileName: "t.pdf", storageKey: "k", sha256: "a".repeat(64), sizeBytes: 1, pageCount: 1, verifyCode: randomUUID(), ...extra,
});

beforeAll(async () => {
  for (const id of [A, B]) await withContext(db, { tenantId: id }, (tx) => tx.insert(tenants).values({ id, name: "Tenant", slug: `sig-${id}` }));
  await withContext(db, { tenantId: A }, async (tx) => {
    clientA = (await tx.insert(clientOrgs).values({ tenantId: A, name: "C" }).returning())[0]!.id;
    docA = (await tx.insert(signDocuments).values(doc(A, { verifyCode: verify, status: "pending" })).returning())[0]!.id;
    const [s] = await tx.insert(signSigners).values({ tenantId: A, documentId: docA, position: 1, name: "n", email: "n@x.test", tokenHash: token }).returning();
    await tx.insert(signEvents).values({ tenantId: A, documentId: docA, signerId: s!.id, seq: 1, type: "sent", prevHash: "", hash: "h", createdAt: new Date() });
  });
});
afterAll(async () => { await owner`DELETE FROM tenants WHERE id IN (${A}, ${B})`; await close(); await owner.end(); });

describe("AXION Sign (0063)", () => {
  it("isolado por organização", async () => {
    for (const table of [signDocuments, signSigners, signEvents]) {
      expect(await withContext(db, { tenantId: A }, (tx) => tx.select().from(table))).toHaveLength(1);
      expect(await withContext(db, { tenantId: B }, (tx) => tx.select().from(table))).toEqual([]);
      expect(await withContext(db, {}, (tx) => tx.select().from(table))).toEqual([]);
    }
    expect(await withContext(db, { tenantId: B }, (tx) => tx.update(signDocuments).set({ title: "x" }).where(eq(signDocuments.id, docA)).returning())).toEqual([]);
    await expect(withContext(db, { tenantId: B }, (tx) => tx.insert(signDocuments).values(doc(A)))).rejects.toThrow();
  });

  it("não referencia dados de outra organização", async () => {
    await expect(withContext(db, { tenantId: B }, (tx) => tx.insert(signDocuments).values(doc(B, { clientOrgId: clientA })))).rejects.toThrow();
    await expect(withContext(db, { tenantId: B }, (tx) => tx.insert(signSigners).values({ tenantId: B, documentId: docA, position: 2, name: "n", email: "b@x.test", tokenHash: randomUUID() }))).rejects.toThrow();
  });

  it("trilha só entra, o original não muda e documento enviado não é apagado", async () => {
    await expect(withContext(db, { tenantId: A }, (tx) => tx.update(signEvents).set({ type: "x" }))).rejects.toThrow();
    await expect(withContext(db, { tenantId: A }, (tx) => tx.delete(signEvents))).rejects.toThrow();
    await expect(withContext(db, { tenantId: A }, (tx) => tx.update(signDocuments).set({ sha256: "b".repeat(64) }))).rejects.toThrow();
    expect(await withContext(db, { tenantId: A }, (tx) => tx.delete(signDocuments).where(eq(signDocuments.id, docA)).returning())).toEqual([]);
  });

  it("os links públicos só revelam a organização dona", async () => {
    const app = postgres(APP_URL, { max: 1 });
    try {
      expect(await app`SELECT tenant_id FROM sign_by_token(${token})`).toEqual([{ tenant_id: A }]);
      expect(await app`SELECT tenant_id FROM sign_by_code(${verify})`).toEqual([{ tenant_id: A }]);
      expect(await app`SELECT * FROM sign_by_token(${randomUUID()})`).toHaveLength(0);
    } finally { await app.end(); }
  });
});
