import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { aiTestRuns, createDb, tenants, withContext } from "../src/index.js";
import { APP_URL, OWNER_URL } from "./env.js";

const { db, close } = createDb(APP_URL, { max: 2 });
const owner = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
const A = randomUUID(), B = randomUUID();
const row = { audience: "staff" as const, question: "q", setup: {}, answer: "a", trace: {}, status: "succeeded" as const, provider: "mock", model: "m", latencyMs: 1, tokens: 0 };
beforeAll(async () => {
  for (const id of [A, B]) await withContext(db, { tenantId: id }, (tx) => tx.insert(tenants).values({ id, name: "Tenant", slug: `lab-${id}` }));
  await withContext(db, { tenantId: A }, (tx) => tx.insert(aiTestRuns).values({ ...row, tenantId: A }));
});
afterAll(async () => { await owner`DELETE FROM tenants WHERE id IN (${A}, ${B})`; await close(); await owner.end(); });

describe("laboratório (0053)", () => {
  it("isolado por organização e sem apagar", async () => {
    expect(await withContext(db, { tenantId: A }, (tx) => tx.select().from(aiTestRuns))).toHaveLength(1);
    expect(await withContext(db, { tenantId: B }, (tx) => tx.select().from(aiTestRuns))).toEqual([]);
    expect(await withContext(db, {}, (tx) => tx.select().from(aiTestRuns))).toEqual([]);
    expect(await withContext(db, { tenantId: B }, (tx) => tx.update(aiTestRuns).set({ comment: "x" }).where(eq(aiTestRuns.tenantId, A)).returning())).toEqual([]);
    await expect(withContext(db, { tenantId: B }, (tx) => tx.insert(aiTestRuns).values({ ...row, tenantId: A }))).rejects.toThrow();
    await expect(withContext(db, { tenantId: A }, (tx) => tx.delete(aiTestRuns))).rejects.toThrow();
  });
});
