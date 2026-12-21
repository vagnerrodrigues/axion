import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { aiConversations, aiMessages, createDb, identities, memberships, tenants, withContext } from "../src/index.js";
import { APP_URL, OWNER_URL } from "./env.js";

const { db, close } = createDb(APP_URL, { max: 2 });
const owner = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
afterAll(async () => { await close(); await owner.end(); });

async function pgError(p: Promise<unknown>) {
  try { await p; } catch (e) { const err = e as { cause?: { message?: string }; message?: string }; return err.cause?.message ?? err.message ?? ""; }
  return "";
}
async function person(label: string) {
  const [i] = await db.insert(identities).values({ email: `${label}-${randomUUID()}@test.axion`, name: label }).returning();
  return i!.id;
}
const talk = (tenantId: string, identityId: string) => withContext(db, { tenantId, identityId }, async (tx) => {
  const [c] = await tx.insert(aiConversations).values({ tenantId, identityId, title: "Conversa" }).returning();
  await tx.insert(aiMessages).values({ tenantId, identityId, conversationId: c!.id, role: "user", content: "oi" });
  return c!.id;
});

const T1 = randomUUID(), T2 = randomUUID();
let ana: string, bia: string, caio: string, convAna: string;
beforeAll(async () => {
  [ana, bia, caio] = await Promise.all([person("ana"), person("bia"), person("caio")]) as [string, string, string];
  for (const [tenantId, people] of [[T1, [ana, bia]], [T2, [caio]]] as const)
    await withContext(db, { tenantId }, async (tx) => {
      await tx.insert(tenants).values({ id: tenantId, name: "T", slug: `as-${tenantId}` });
      await tx.insert(memberships).values(people.map((identityId) => ({ tenantId, identityId, role: "admin" as const })));
    });
  convAna = await talk(T1, ana);
  await talk(T1, bia);
  await talk(T2, caio);
});

describe("Assistente: conversa é privada da pessoa", () => {
  for (const [name, table] of Object.entries({ aiConversations, aiMessages })) {
    it(`${name}: cada pessoa só lê as próprias linhas, mesmo na mesma organização`, async () => {
      const rows = await withContext(db, { tenantId: T1, identityId: ana }, (tx) => tx.select().from(table));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ tenantId: T1, identityId: ana });
    });
    it(`${name}: outro tenant, sem identidade ou sem tenant não lê nada`, async () => {
      expect(await withContext(db, { tenantId: T2, identityId: ana }, (tx) => tx.select().from(table))).toEqual([]);
      expect(await withContext(db, { tenantId: T1 }, (tx) => tx.select().from(table))).toEqual([]);
      expect(await withContext(db, {}, (tx) => tx.select().from(table))).toEqual([]);
    });
  }

  it("ninguém escreve na conversa de outra pessoa", async () => {
    const asBia = (identityId: string) => pgError(withContext(db, { tenantId: T1, identityId: bia }, (tx) =>
      tx.insert(aiMessages).values({ tenantId: T1, identityId, conversationId: convAna, role: "user", content: "x" })));
    expect(await asBia(bia)).toMatch(/foreign key/);
    expect(await asBia(ana)).toMatch(/row-level security/);
  });

  it("mensagem não é editada; apagar a conversa leva as mensagens", async () => {
    expect(await pgError(withContext(db, { tenantId: T1, identityId: ana }, (tx) => tx.update(aiMessages).set({ content: "y" })))).toMatch(/permission denied/);
    await withContext(db, { tenantId: T1, identityId: ana }, (tx) => tx.delete(aiConversations).where(eq(aiConversations.id, convAna)));
    const [r] = await owner`SELECT count(*)::int AS n FROM ai_messages WHERE conversation_id = ${convAna}`;
    expect(r!.n).toBe(0);
  });
});
