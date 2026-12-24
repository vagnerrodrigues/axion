import { randomUUID } from "node:crypto";
import { asc, eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, identities, memberships, teams, tenants, ticketStatusSpans, tickets, withContext } from "../src/index.js";
import { APP_URL, OWNER_URL } from "./env.js";

/** 0040: trechos de tempo por status, escritos só pelo gatilho e isolados por tenant. */
const { db, close } = createDb(APP_URL, { max: 2 });
const owner = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
afterAll(async () => { await close(); await owner.end(); });

async function seed(label: string) {
  const tenantId = randomUUID();
  const [i] = await db.insert(identities).values({ email: `${label}-${tenantId}@test.axion`, name: label }).returning();
  return withContext(db, { tenantId }, async (tx) => {
    await tx.insert(tenants).values({ id: tenantId, name: `T ${label}`, slug: `sp-${tenantId}` });
    await tx.insert(memberships).values({ tenantId, identityId: i!.id, role: "admin" });
    const [team] = await tx.insert(teams).values({ tenantId, name: "N1" }).returning();
    const [t] = await tx.insert(tickets).values({ tenantId, subject: "Teste" }).returning();
    return { tenantId, identityId: i!.id, teamId: team!.id, ticketId: t!.id };
  });
}
const spans = (tenantId: string, ticketId: string) => withContext(db, { tenantId }, (tx) =>
  tx.select().from(ticketStatusSpans).where(eq(ticketStatusSpans.ticketId, ticketId)).orderBy(asc(ticketStatusSpans.enteredAt), asc(ticketStatusSpans.id)));

describe("tempo por status (0040)", () => {
  let A: Awaited<ReturnType<typeof seed>>, B: Awaited<ReturnType<typeof seed>>;
  beforeAll(async () => { A = await seed("spA"); B = await seed("spB"); });

  it("o gatilho abre e fecha os trechos, sem buraco entre eles", async () => {
    const set = (v: Partial<typeof tickets.$inferInsert>) => withContext(db, { tenantId: A.tenantId }, (tx) => tx.update(tickets).set(v).where(eq(tickets.id, A.ticketId)));
    await set({ status: "open", assigneeId: A.identityId });
    await set({ teamId: A.teamId }); // mesma situação, outra fila
    await set({ subject: "Só o título" }); // não abre trecho
    await set({ status: "pending_customer" });
    const s = await spans(A.tenantId, A.ticketId);
    expect(s.map((x) => [x.status, x.isEntry, x.teamId, x.assigneeId])).toEqual([
      ["new", true, null, null], ["open", true, null, A.identityId], ["open", false, A.teamId, A.identityId], ["pending_customer", true, A.teamId, A.identityId]]);
    s.slice(0, -1).forEach((x, i) => expect(x.leftAt).toEqual(s[i + 1]!.enteredAt));
    expect(s.at(-1)!.leftAt).toBeNull();
  });

  it("outro tenant não lê, e a aplicação não escreve nem apaga", async () => {
    expect(await spans(B.tenantId, A.ticketId)).toEqual([]);
    const as = (q: ReturnType<typeof sql>) => withContext(db, { tenantId: A.tenantId }, (tx) => tx.execute(q));
    await expect(as(sql`UPDATE ticket_status_spans SET entered_at = now()`)).rejects.toThrow();
    await expect(as(sql`DELETE FROM ticket_status_spans`)).rejects.toThrow();
    await expect(as(sql`INSERT INTO ticket_status_spans (tenant_id, ticket_id, status, entered_at) VALUES (${A.tenantId}, ${A.ticketId}, 'open', now())`)).rejects.toThrow();
    await expect(as(sql`SELECT ticket_spans_rebuild(${A.ticketId})`)).rejects.toThrow();
  });

  it("histórico antigo: reconstrói da auditoria e completa o que ela não registrava", async () => {
    const at = (h: number) => new Date(Date.UTC(2026, 10, 2, h)).toISOString();
    const [t] = await owner`INSERT INTO tickets (tenant_id, subject, status, assignee_id, created_at, first_responded_at, resolved_at, closed_at)
      VALUES (${B.tenantId}, 'Antigo', 'closed', ${B.identityId}, ${at(8)}, ${at(9)}, ${at(15)}, ${at(18)}) RETURNING id`;
    const audit = (action: string, h: number, metadata: object) => owner`INSERT INTO audit_events (tenant_id, actor_type, action, target_type, target_id, metadata, created_at)
      VALUES (${B.tenantId}, 'user', ${action}, 'ticket', ${t!.id}, ${owner.json(metadata as never)}, ${at(h)})`;
    await audit("ticket.created", 8, {});
    await audit("ticket.updated", 9, { changes: { assigneeId: { from: null, to: B.identityId } } }); // novo -> aberto, implícito
    await audit("ticket.updated", 10, { changes: { status: { from: "open", to: "pending_customer" } } });
    await audit("ticket.message_added", 13, { via: "portal" }); // cliente respondeu: voltou a aberto, implícito
    await audit("ticket.updated", 15, { changes: { status: { from: "open", to: "resolved" } } });
    await audit("ticket.updated", 18, { changes: { status: { from: "resolved", to: "closed" } } });
    await owner`SELECT ticket_spans_rebuild(${t!.id})`;
    const s = await spans(B.tenantId, t!.id as string);
    expect(s.map((x) => [x.status, x.enteredAt.toISOString(), x.estimated])).toEqual([
      ["new", at(8), false], ["open", at(9), false], ["pending_customer", at(10), false], ["open", at(13), false], ["resolved", at(15), false], ["closed", at(18), false]]);
  });

  it("chamado sem auditoria usa as próprias datas; o que não tem data fica como estimado", async () => {
    const [done] = await owner`INSERT INTO tickets (tenant_id, subject, status, created_at, first_responded_at, resolved_at, closed_at)
      VALUES (${B.tenantId}, 'Importado', 'closed', now() - interval '5 days', now() - interval '4 days', now() - interval '3 days', now() - interval '1 day') RETURNING id`;
    const [wait] = await owner`INSERT INTO tickets (tenant_id, subject, status, created_at) VALUES (${B.tenantId}, 'Parado', 'on_hold', now() - interval '5 days') RETURNING id`;
    await owner`SELECT ticket_spans_rebuild(id) FROM tickets WHERE id IN (${done!.id}, ${wait!.id})`;
    expect((await spans(B.tenantId, done!.id as string)).map((x) => x.status)).toEqual(["new", "open", "resolved", "closed"]);
    expect((await spans(B.tenantId, wait!.id as string)).map((x) => [x.status, x.estimated])).toEqual([["new", false], ["on_hold", true]]);
  });

  it("apagar a organização não esbarra no gatilho", async () => {
    const C = await seed("spC");
    await withContext(db, { tenantId: C.tenantId }, (tx) => tx.update(tickets).set({ status: "open", assigneeId: C.identityId, teamId: C.teamId }).where(eq(tickets.id, C.ticketId)));
    await owner`DELETE FROM tenants WHERE id = ${C.tenantId}`;
    expect((await owner`SELECT count(*)::int AS n FROM ticket_status_spans WHERE tenant_id = ${C.tenantId}`)[0]!.n).toBe(0);
  });
});
