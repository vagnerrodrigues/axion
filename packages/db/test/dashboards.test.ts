import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, dashboardRoleDefaults, dashboards, dashboardShares, identities, memberships, tenants, withContext } from "../src/index.js";
import { APP_URL, OWNER_URL } from "./env.js";

const { db, close } = createDb(APP_URL, { max: 2 });
const owner = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
const A = randomUUID(), B = randomUUID(), ana = randomUUID(), D = randomUUID();

beforeAll(async () => {
  for (const id of [A, B]) await withContext(db, { tenantId: id }, (tx) => tx.insert(tenants).values({ id, name: "Tenant", slug: `dsh-${id}` }));
  await owner`INSERT INTO identities (id, email, name) VALUES (${ana}, ${`dsh-${ana}@test.axion`}, 'Ana')`;
  await withContext(db, { tenantId: A }, async (tx) => {
    await tx.insert(memberships).values({ tenantId: A, identityId: ana, role: "manager" });
    await tx.insert(dashboards).values({ id: D, tenantId: A, ownerId: ana, name: "Operação" });
    await tx.insert(dashboardShares).values({ tenantId: A, dashboardId: D, role: "technician" });
    await tx.insert(dashboardRoleDefaults).values({ tenantId: A, dashboardId: D, role: "technician" });
  });
});
afterAll(async () => {
  await owner`DELETE FROM tenants WHERE id IN (${A}, ${B})`;
  await owner`DELETE FROM identities WHERE id = ${ana}`;
  await close(); await owner.end();
});

describe("painéis (0060)", () => {
  it("isolados por organização", async () => {
    for (const table of [dashboards, dashboardShares, dashboardRoleDefaults] as const) {
      expect(await withContext(db, { tenantId: A }, (tx) => tx.select().from(table))).toHaveLength(1);
      expect(await withContext(db, { tenantId: B }, (tx) => tx.select().from(table))).toEqual([]);
      expect(await withContext(db, {}, (tx) => tx.select().from(table))).toEqual([]);
    }
    expect(await withContext(db, { tenantId: B }, (tx) => tx.delete(dashboards).where(eq(dashboards.id, D)).returning())).toEqual([]);
    // FK composta: B não aponta para painel de A.
    await expect(withContext(db, { tenantId: B }, (tx) => tx.insert(dashboardRoleDefaults).values({ tenantId: B, dashboardId: D, role: "admin" }))).rejects.toThrow();
    await expect(withContext(db, { tenantId: B }, (tx) => tx.insert(dashboards).values({ tenantId: A, ownerId: ana, name: "x" }))).rejects.toThrow();
  });
});
