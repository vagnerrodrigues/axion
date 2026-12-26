import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { aiBehavior, aiConfigVersions, aiSkillSettings, createDb, tenants, withContext } from "../src/index.js";
import { APP_URL, OWNER_URL } from "./env.js";

const { db, close } = createDb(APP_URL, { max: 2 });
const owner = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
const A = randomUUID(), B = randomUUID();
beforeAll(async () => {
  for (const id of [A, B]) await withContext(db, { tenantId: id }, (tx) => tx.insert(tenants).values({ id, name: "Tenant", slug: `cf-${id}` }));
  await withContext(db, { tenantId: A }, async (tx) => {
    await tx.insert(aiBehavior).values({ tenantId: A, scope: "global", settings: {} });
    await tx.insert(aiSkillSettings).values({ tenantId: A, skill: "get_ticket" });
    await tx.insert(aiConfigVersions).values({ tenantId: A, kind: "skill", key: "get_ticket", version: 1, data: {}, published: true });
  });
});
afterAll(async () => { await owner`DELETE FROM tenants WHERE id IN (${A}, ${B})`; await close(); await owner.end(); });

describe("personalidade e habilidades (0052)", () => {
  it("isolados por organização; histórico é só de acréscimo", async () => {
    for (const table of [aiBehavior, aiSkillSettings, aiConfigVersions]) {
      expect(await withContext(db, { tenantId: A }, (tx) => tx.select().from(table))).toHaveLength(1);
      expect(await withContext(db, { tenantId: B }, (tx) => tx.select().from(table))).toEqual([]);
      expect(await withContext(db, {}, (tx) => tx.select().from(table))).toEqual([]);
    }
    await expect(withContext(db, { tenantId: B }, (tx) => tx.insert(aiBehavior).values({ tenantId: A, scope: "staff", settings: {} }))).rejects.toThrow();
    await expect(withContext(db, { tenantId: A }, (tx) => tx.delete(aiConfigVersions))).rejects.toThrow();
    await expect(withContext(db, { tenantId: A }, (tx) => tx.update(aiConfigVersions).set({ published: false }))).rejects.toThrow();
  });
});
