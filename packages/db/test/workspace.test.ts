import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, identities, memberships, tenants, ticketMessages, ticketReads, tickets, timeEntries, withContext } from "../src/index.js";
import { APP_URL, OWNER_URL } from "./env.js";

/** 0017: apontamento ligado à mensagem e leitura da conversa (ticket_reads), isolados por tenant. */
const { db, close } = createDb(APP_URL, { max: 2 });
const owner = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
afterAll(async () => { await close(); await owner.end(); });

async function seed(label: string) {
  const tenantId = randomUUID();
  const [identity] = await db.insert(identities).values({ email: `${label}-${tenantId}@test.axion`, name: label }).returning();
  const identityId = identity!.id;
  return withContext(db, { tenantId }, async (tx) => {
    await tx.insert(tenants).values({ id: tenantId, name: `T ${label}`, slug: `w-${tenantId}` });
    await tx.insert(memberships).values({ tenantId, identityId, role: "admin" });
    const [t] = await tx.insert(tickets).values({ tenantId, subject: "Teste" }).returning();
    const [m] = await tx.insert(ticketMessages).values({ tenantId, ticketId: t!.id, authorType: "user", authorId: identityId, body: "Feito" }).returning();
    return { tenantId, identityId, ticketId: t!.id, messageId: m!.id };
  });
}

describe("vínculo apontamento ↔ mensagem e leituras", () => {
  let A: Awaited<ReturnType<typeof seed>>;
  let B: Awaited<ReturnType<typeof seed>>;
  beforeAll(async () => { A = await seed("A"); B = await seed("B"); });

  const entry = (s: typeof A, messageId: string) => ({
    tenantId: s.tenantId, identityId: s.identityId, ticketId: s.ticketId, messageId, workDate: "2026-12-20", minutes: 30, description: "Feito",
  });

  it("um apontamento por mensagem", async () => {
    await withContext(db, { tenantId: A.tenantId }, (tx) => tx.insert(timeEntries).values(entry(A, A.messageId)));
    await expect(withContext(db, { tenantId: A.tenantId }, (tx) => tx.insert(timeEntries).values(entry(A, A.messageId)))).rejects.toThrow();
  });

  it("não liga apontamento a mensagem de outro tenant", async () => {
    await expect(withContext(db, { tenantId: A.tenantId }, (tx) => tx.insert(timeEntries).values(entry(A, B.messageId)))).rejects.toThrow();
  });

  it("leituras ficam no tenant", async () => {
    await withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.insert(ticketReads).values({ tenantId: A.tenantId, ticketId: A.ticketId, identityId: A.identityId }));
    const fromB = await withContext(db, { tenantId: B.tenantId }, (tx) => tx.select().from(ticketReads).where(eq(ticketReads.ticketId, A.ticketId)));
    expect(fromB).toEqual([]);
    await expect(withContext(db, { tenantId: B.tenantId }, (tx) =>
      tx.insert(ticketReads).values({ tenantId: A.tenantId, ticketId: A.ticketId, identityId: B.identityId }))).rejects.toThrow();
    const [own] = await owner`SELECT count(*)::int AS n FROM ticket_reads WHERE tenant_id = ${A.tenantId}`;
    expect(own!.n).toBe(1);
  });
});
