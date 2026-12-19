import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, identities, memberships, supportAccessGrants, tenants, withContext } from "../src/index.js";
import { APP_URL, OWNER_URL } from "./env.js";

const { db, close } = createDb(APP_URL, { max: 2 });
const owner = createDb(OWNER_URL, { max: 1 });
afterAll(async () => { await close(); await owner.close(); });

async function seed(label: string) {
  const tenantId = randomUUID();
  const [i] = await db.insert(identities).values({ email: `${label}-${tenantId}@test.axion`, name: label }).returning();
  await withContext(db, { tenantId }, async (tx) => {
    await tx.insert(tenants).values({ id: tenantId, name: `T ${label}`, slug: `pg-${tenantId}` });
    await tx.insert(memberships).values({ tenantId, identityId: i!.id, role: "admin" });
    await tx.insert(supportAccessGrants).values({ tenantId, grantedBy: i!.id, expiresAt: new Date(Date.now() + 3_600_000) });
  });
  return { tenantId, identityId: i!.id };
}
let A: Awaited<ReturnType<typeof seed>>;
let B: Awaited<ReturnType<typeof seed>>;
beforeAll(async () => { A = await seed("ga"); B = await seed("gb"); });

describe("Governança (migração 0011)", () => {
  it("autorizações de suporte isoladas por organização", async () => {
    const rows = await withContext(db, { tenantId: A.tenantId }, (tx) => tx.select().from(supportAccessGrants));
    expect(rows.length).toBe(1);
    expect(rows[0]!.tenantId).toBe(A.tenantId);
    expect(await withContext(db, {}, (tx) => tx.select().from(supportAccessGrants))).toEqual([]);
    // A não cria autorização em nome de B
    await expect(withContext(db, { tenantId: A.tenantId }, (tx) => tx.insert(supportAccessGrants)
      .values({ tenantId: B.tenantId, grantedBy: B.identityId, expiresAt: new Date() }))).rejects.toThrow();
    // só revogação é editável; prazo não
    await expect(withContext(db, { tenantId: A.tenantId }, (tx) => tx.update(supportAccessGrants).set({ expiresAt: new Date(Date.now() + 1e10) })
      .where(eq(supportAccessGrants.tenantId, A.tenantId)))).rejects.toThrow();
  });

  it("app não apaga auditoria nem organização, mesmo forjando a variável de expurgo", async () => {
    await expect(withContext(db, { tenantId: A.tenantId }, async (tx) => {
      await tx.execute(sql`SELECT set_config('axion.purging_tenant', ${A.tenantId}, true)`);
      await tx.execute(sql`DELETE FROM audit_events WHERE tenant_id = ${A.tenantId}`);
    })).rejects.toThrow();
    await expect(withContext(db, { tenantId: A.tenantId }, (tx) => tx.delete(tenants).where(eq(tenants.id, A.tenantId)))).rejects.toThrow();
  });

  it("funções de operador e expurgo recusam quem não é owner", async () => {
    const r = await withContext(db, { identityId: A.identityId }, (tx) => tx.execute(sql`SELECT platform_purge_tenant(${A.tenantId}, 'T ga') AS r`)) as unknown as { r: string }[];
    expect(r[0]!.r).toBe("forbidden");
    const s = await withContext(db, { identityId: A.identityId }, (tx) => tx.execute(sql`SELECT platform_add_operator('x@y.z', 'owner') AS r`)) as unknown as { r: string }[];
    expect(s[0]!.r).toBe("forbidden");
    await expect(withContext(db, { identityId: A.identityId }, (tx) => tx.execute(sql`SELECT * FROM platform_support_grant(${A.tenantId})`))).rejects.toThrow();
    await owner.db.execute(sql`INSERT INTO platform_admins (identity_id, role) VALUES (${B.identityId}, 'admin')`);
    const p = await withContext(db, { identityId: B.identityId }, (tx) => tx.execute(sql`SELECT platform_purge_tenant(${A.tenantId}, 'T ga') AS r`)) as unknown as { r: string }[];
    expect(p[0]!.r).toBe("forbidden");
  });
});
