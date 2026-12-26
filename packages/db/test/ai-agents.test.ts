import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { aiAgents, createDb, tenants, withContext } from "../src/index.js";
import { APP_URL, OWNER_URL } from "./env.js";

const { db, close } = createDb(APP_URL, { max: 2 });
const owner = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
const A = randomUUID(), B = randomUUID();
const row = { name: "Fiscal", instructions: "x", keywords: ["nfe"], modules: ["staff" as const] };
beforeAll(async () => {
  for (const id of [A, B]) await withContext(db, { tenantId: id }, (tx) => tx.insert(tenants).values({ id, name: "Tenant", slug: `agt-${id}` }));
  await withContext(db, { tenantId: A }, (tx) => tx.insert(aiAgents).values({ ...row, tenantId: A }));
});
afterAll(async () => { await owner`DELETE FROM tenants WHERE id IN (${A}, ${B})`; await close(); await owner.end(); });

describe("especialistas (0055)", () => {
  it("isolado por organização", async () => {
    expect(await withContext(db, { tenantId: A }, (tx) => tx.select().from(aiAgents))).toHaveLength(1);
    expect(await withContext(db, { tenantId: B }, (tx) => tx.select().from(aiAgents))).toEqual([]);
    expect(await withContext(db, {}, (tx) => tx.select().from(aiAgents))).toEqual([]);
    expect(await withContext(db, { tenantId: B }, (tx) => tx.delete(aiAgents).where(eq(aiAgents.tenantId, A)).returning())).toEqual([]);
    await expect(withContext(db, { tenantId: B }, (tx) => tx.insert(aiAgents).values({ ...row, tenantId: A, name: "y" }))).rejects.toThrow();
  });
});
