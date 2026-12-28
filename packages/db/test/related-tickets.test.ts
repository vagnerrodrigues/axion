import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, tenants, tickets, withContext } from "../src/index.js";
import { APP_URL, OWNER_URL } from "./env.js";

const { db, close } = createDb(APP_URL, { max: 2 });
const owner = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
const A = randomUUID(), B = randomUUID();
let ticketA = "";

beforeAll(async () => {
  for (const id of [A, B]) await withContext(db, { tenantId: id }, (tx) => tx.insert(tenants).values({ id, name: "Tenant", slug: `rel-${id}` }));
  ticketA = await withContext(db, { tenantId: A }, async (tx) => (await tx.insert(tickets).values({ tenantId: A, subject: "original" }).returning())[0]!.id);
});
afterAll(async () => { await owner`DELETE FROM tenants WHERE id IN (${A}, ${B})`; await close(); await owner.end(); });

describe("chamado relacionado (0061)", () => {
  it("não liga a chamado de outra organização nem a si mesmo", async () => {
    await expect(withContext(db, { tenantId: B }, (tx) => tx.insert(tickets).values({ tenantId: B, subject: "x", relatedTicketId: ticketA }))).rejects.toThrow();
    await expect(withContext(db, { tenantId: A }, (tx) => tx.update(tickets).set({ relatedTicketId: ticketA }).where(eq(tickets.id, ticketA)))).rejects.toThrow();
    const [next] = await withContext(db, { tenantId: A }, (tx) => tx.insert(tickets).values({ tenantId: A, subject: "de novo", relatedTicketId: ticketA }).returning());
    expect(next!.relatedTicketId).toBe(ticketA);
    expect(await withContext(db, { tenantId: B }, (tx) => tx.select().from(tickets))).toEqual([]);
  });
});
