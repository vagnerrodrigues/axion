import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";
import { createDb, identities, memberships, tenants, withContext } from "../src/index.js";
import { APP_URL, OWNER_URL } from "./env.js";

/** 0056: tema do avatar da assistente, da pessoa e da organização. */
const { db, close } = createDb(APP_URL, { max: 2 });
const owner = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
afterAll(async () => { await close(); await owner.end(); });

async function seed(label: string) {
  const tenantId = randomUUID();
  const [identity] = await db.insert(identities).values({ email: `${label}-${tenantId}@test.axion`, name: label }).returning();
  await withContext(db, { tenantId }, async (tx) => {
    await tx.insert(tenants).values({ id: tenantId, name: `T ${label}`, slug: `av-${tenantId}` });
    await tx.insert(memberships).values({ tenantId, identityId: identity!.id, role: "admin" });
  });
  return { tenantId, identityId: identity!.id };
}

describe("tema do avatar", () => {
  it("começa sem escolha e o banco recusa formato inválido", async () => {
    const a = await seed("padrao");
    const [i] = await db.select().from(identities).where(eq(identities.id, a.identityId));
    expect(i!.assistantAvatar).toBeNull();
    await expect(owner`UPDATE identities SET assistant_avatar = '../x' WHERE id = ${a.identityId}`).rejects.toThrow();
    await expect(owner`UPDATE tenants SET assistant_avatar = '' WHERE id = ${a.tenantId}`).rejects.toThrow();
  });

  it("um tenant não muda o padrão de outro", async () => {
    const a = await seed("a"), b = await seed("b");
    const touched = await withContext(db, { tenantId: b.tenantId }, (tx) =>
      tx.update(tenants).set({ assistantAvatar: "aurora" }).where(eq(tenants.id, a.tenantId)).returning());
    expect(touched).toEqual([]);
    const own = await withContext(db, { tenantId: a.tenantId }, (tx) =>
      tx.update(tenants).set({ assistantAvatar: "pulse" }).where(eq(tenants.id, a.tenantId)).returning());
    expect(own[0]!.assistantAvatar).toBe("pulse");
  });
});
