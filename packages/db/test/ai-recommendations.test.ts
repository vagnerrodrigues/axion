import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { aiRecommendations, createDb, tenants, withContext } from "../src/index.js";
import { APP_URL, OWNER_URL } from "./env.js";

const { db, close } = createDb(APP_URL, { max: 2 });
const owner = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
const A = randomUUID(), B = randomUUID();
const row = { key: "noKnowledge:", status: "approved" as const, evidenceCount: 1 };
beforeAll(async () => {
  for (const id of [A, B]) await withContext(db, { tenantId: id }, (tx) => tx.insert(tenants).values({ id, name: "Tenant", slug: `rec-${id}` }));
  await withContext(db, { tenantId: A }, (tx) => tx.insert(aiRecommendations).values({ ...row, tenantId: A }));
});
afterAll(async () => { await owner`DELETE FROM tenants WHERE id IN (${A}, ${B})`; await close(); await owner.end(); });

describe("recomendações (0054)", () => {
  it("isolado por organização", async () => {
    expect(await withContext(db, { tenantId: A }, (tx) => tx.select().from(aiRecommendations))).toHaveLength(1);
    expect(await withContext(db, { tenantId: B }, (tx) => tx.select().from(aiRecommendations))).toEqual([]);
    expect(await withContext(db, {}, (tx) => tx.select().from(aiRecommendations))).toEqual([]);
    expect(await withContext(db, { tenantId: B }, (tx) => tx.delete(aiRecommendations).where(eq(aiRecommendations.tenantId, A)).returning())).toEqual([]);
    await expect(withContext(db, { tenantId: B }, (tx) => tx.insert(aiRecommendations).values({ ...row, tenantId: A, key: "x" }))).rejects.toThrow();
  });
});
