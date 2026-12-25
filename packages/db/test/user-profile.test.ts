import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";
import { clientContacts, clientOrgs, createDb, identities, memberships, notifications, tenants, withContext } from "../src/index.js";
import { APP_URL, OWNER_URL } from "./env.js";

/** 0048: perfil e preferências. Colunas novas com limites no banco; telefone e avisos continuam isolados por tenant. */
const { db, close } = createDb(APP_URL, { max: 2 });
const owner = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
afterAll(async () => { await close(); await owner.end(); });

async function seed(label: string) {
  const tenantId = randomUUID();
  const [identity] = await db.insert(identities).values({ email: `${label}-${tenantId}@test.axion`, name: label }).returning();
  const identityId = identity!.id;
  return withContext(db, { tenantId }, async (tx) => {
    await tx.insert(tenants).values({ id: tenantId, name: `T ${label}`, slug: `p-${tenantId}` });
    await tx.insert(memberships).values({ tenantId, identityId, role: "requester" });
    const [org] = await tx.insert(clientOrgs).values({ tenantId, name: "Cliente" }).returning();
    const [c] = await tx.insert(clientContacts).values({ tenantId, clientOrgId: org!.id, name: label, identityId }).returning();
    return { tenantId, identityId, contactId: c!.id };
  });
}

describe("perfil e preferências", () => {
  it("padrões da pessoa e limites no banco", async () => {
    const a = await seed("padrao");
    const [i] = await db.select().from(identities).where(eq(identities.id, a.identityId));
    expect(i).toMatchObject({ theme: "dark", notifyPrefs: {}, avatarKey: null });
    await expect(owner`UPDATE identities SET theme = 'rosa' WHERE id = ${a.identityId}`).rejects.toThrow();
    await expect(owner`UPDATE identities SET notify_prefs = '[1]'::jsonb WHERE id = ${a.identityId}`).rejects.toThrow();
  });

  it("um tenant não altera o telefone nem lê os avisos de outro", async () => {
    const a = await seed("a"), b = await seed("b");
    const touched = await withContext(db, { tenantId: b.tenantId }, (tx) =>
      tx.update(clientContacts).set({ phone: "+55 11 90000-0000" }).where(eq(clientContacts.id, a.contactId)).returning());
    expect(touched).toEqual([]);
    await withContext(db, { tenantId: a.tenantId }, (tx) =>
      tx.insert(notifications).values({ tenantId: a.tenantId, identityId: a.identityId, kind: "ticket.reply", title: "x" }));
    const seen = await withContext(db, { tenantId: b.tenantId }, (tx) => tx.select().from(notifications).where(eq(notifications.identityId, a.identityId)));
    expect(seen).toEqual([]);
  });
});
