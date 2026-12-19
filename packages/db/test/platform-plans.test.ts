import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, identities, tenants, withContext } from "../src/index.js";
import { APP_URL, OWNER_URL } from "./env.js";

const { db, close } = createDb(APP_URL, { max: 2 });
const owner = createDb(OWNER_URL, { max: 1 });
afterAll(async () => { await close(); await owner.close(); });

let tenantId: string;
let identityId: string;
beforeAll(async () => {
  tenantId = randomUUID();
  const [i] = await db.insert(identities).values({ email: `pp-${tenantId}@test.axion`, name: "PP" }).returning();
  identityId = i!.id;
  await withContext(db, { tenantId }, (tx) => tx.insert(tenants).values({ id: tenantId, name: "Plano", slug: `pp-${tenantId}` }));
});

describe("Plano, limites e módulos (migração 0009)", () => {
  it("nova organização nasce em trial de 30 dias, sem limites", async () => {
    const [t] = await withContext(db, { tenantId }, (tx) => tx.select().from(tenants).where(eq(tenants.id, tenantId)));
    expect(t).toMatchObject({ plan: "trial", maxUsers: null, aiDailyRuns: null, modules: {} });
    expect(t!.trialEndsAt!.getTime()).toBeGreaterThan(Date.now() + 29 * 86_400_000);
  });

  it("a app altera nome/idioma, mas não plano, limites, módulos nem status", async () => {
    await withContext(db, { tenantId }, (tx) => tx.update(tenants).set({ name: "Plano 2" }).where(eq(tenants.id, tenantId)));
    for (const set of [{ plan: "enterprise" }, { maxUsers: 999 }, { aiDailyRuns: 999 }, { modules: { ai: false } }, { status: "active" }, { trialEndsAt: null }]) {
      await expect(withContext(db, { tenantId }, (tx) => tx.update(tenants).set(set as never).where(eq(tenants.id, tenantId))))
        .rejects.toThrow();
    }
  });

  it("funções do console recusam quem não é operador", async () => {
    await expect(withContext(db, { identityId }, (tx) => tx.execute(sql`SELECT platform_update_tenant(${tenantId}, '{"plan":"pro"}'::jsonb)`))).rejects.toThrow();
    await expect(withContext(db, { identityId }, (tx) => tx.execute(sql`SELECT * FROM platform_tenant_detail(${tenantId})`))).rejects.toThrow();
    await expect(withContext(db, { identityId }, (tx) => tx.execute(sql`SELECT platform_reset_mfa(${tenantId}, ${identityId})`))).rejects.toThrow();
    await expect(withContext(db, { identityId }, (tx) => tx.execute(sql`SELECT platform_create_password_reset(${tenantId}, ${identityId}, 'h')`))).rejects.toThrow();
  });

  it("password_resets não é legível nem gravável pela app", async () => {
    await owner.db.execute(sql`INSERT INTO password_resets (identity_id, token_hash, expires_at) VALUES (${identityId}, ${"h-" + tenantId}, now() + interval '1 hour')`);
    await expect(withContext(db, { tenantId, identityId }, (tx) => tx.execute(sql`SELECT * FROM password_resets`))).rejects.toThrow();
    await expect(withContext(db, { identityId }, (tx) =>
      tx.execute(sql`INSERT INTO password_resets (identity_id, token_hash, expires_at) VALUES (${identityId}, 'x', now())`))).rejects.toThrow();
    // o consumo pela função funciona uma vez só
    const once = await withContext(db, {}, (tx) => tx.execute(sql`SELECT password_reset_consume(${"h-" + tenantId}) AS id`)) as unknown as { id: string | null }[];
    expect(once[0]!.id).toBe(identityId);
    const twice = await withContext(db, {}, (tx) => tx.execute(sql`SELECT password_reset_consume(${"h-" + tenantId}) AS id`)) as unknown as { id: string | null }[];
    expect(twice[0]!.id).toBeNull();
  });
});
