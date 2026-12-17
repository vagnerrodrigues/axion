import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auditEvents, clientOrgs, createDb, identities, memberships, tenants, withContext } from "../src/index.js";
import { APP_URL } from "./env.js";

const { db, close } = createDb(APP_URL, { max: 2 });
afterAll(() => close());

const A = randomUUID();
const B = randomUUID();
let aliceId = "";
let bobId = "";

async function seedTenant(tenantId: string, label: string) {
  const [identity] = await db.insert(identities)
    .values({ email: `${label}-${tenantId}@test.axion`, name: label }).returning();
  await withContext(db, { tenantId }, async (tx) => {
    await tx.insert(tenants).values({ id: tenantId, name: `Tenant ${label}`, slug: `t-${tenantId}` });
    await tx.insert(memberships).values({ tenantId, identityId: identity!.id, role: "admin" });
    await tx.insert(clientOrgs).values({ tenantId, name: `Cliente de ${label}`, domain: `${label}-${tenantId}.com` });
    await tx.insert(auditEvents).values({ tenantId, actorType: "user", actorId: identity!.id, action: "test.seed" });
  });
  return identity!.id;
}

/** Drizzle embrulha o erro do Postgres em `cause`: devolve a mensagem original. */
async function pgError(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const err = e as { cause?: { message?: string }; message: string };
    return err.cause?.message ?? err.message;
  }
  return "no error";
}

beforeAll(async () => {
  aliceId = await seedTenant(A, "alice");
  bobId = await seedTenant(B, "bob");
});

describe("isolamento entre tenants", () => {
  const tables = { tenants, memberships, clientOrgs, auditEvents } as const;

  for (const [name, table] of Object.entries(tables)) {
    it(`${name}: tenant A não enxerga linhas do tenant B`, async () => {
      const rows = await withContext(db, { tenantId: A }, (tx) => tx.select().from(table));
      const ids = rows.map((r) => ("tenantId" in r ? r.tenantId : r.id));
      expect(ids.length).toBeGreaterThan(0);
      expect(ids.every((id) => id === A)).toBe(true);
    });

    it(`${name}: sem contexto de tenant não devolve nada`, async () => {
      const rows = await withContext(db, {}, (tx) => tx.select().from(table));
      expect(rows).toEqual([]);
    });
  }

  it("não grava linha com tenant_id de outro tenant", async () => {
    const msg = await pgError(
      withContext(db, { tenantId: A }, (tx) => tx.insert(clientOrgs).values({ tenantId: B, name: "invasor" })),
    );
    expect(msg).toMatch(/row-level security/);
  });

  it("não altera nem apaga dados de outro tenant", async () => {
    const updated = await withContext(db, { tenantId: A }, (tx) =>
      tx.update(clientOrgs).set({ name: "hack" }).where(eq(clientOrgs.tenantId, B)).returning());
    const deleted = await withContext(db, { tenantId: A }, (tx) =>
      tx.delete(clientOrgs).where(eq(clientOrgs.tenantId, B)).returning());
    expect(updated).toEqual([]);
    expect(deleted).toEqual([]);
  });

  it("identidade vê os próprios vínculos, mas não os de outros", async () => {
    const rows = await withContext(db, { identityId: aliceId }, (tx) => tx.select().from(memberships));
    expect(rows.map((r) => r.identityId)).toEqual([aliceId]);
    const t = await withContext(db, { identityId: aliceId }, (tx) => tx.select().from(tenants));
    expect(t.map((r) => r.id)).toEqual([A]);
    expect(bobId).not.toBe(aliceId);
  });

  it("auditoria é append-only", async () => {
    const upd = await pgError(
      withContext(db, { tenantId: A }, (tx) => tx.update(auditEvents).set({ action: "x" }).where(eq(auditEvents.tenantId, A))),
    );
    const del = await pgError(
      withContext(db, { tenantId: A }, (tx) => tx.delete(auditEvents).where(eq(auditEvents.tenantId, A))),
    );
    expect(upd).toMatch(/permission denied|append-only/);
    expect(del).toMatch(/permission denied|append-only/);
  });
});
