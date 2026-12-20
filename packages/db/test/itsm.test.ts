import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  catalogItems, changeApprovals, changes, createDb, identities, memberships, problemTickets, problems, releases, tenants, ticketApprovals, tickets, withContext,
} from "../src/index.js";
import { APP_URL } from "./env.js";

const { db, close } = createDb(APP_URL, { max: 2 });
afterAll(async () => { await close(); });

async function pgError(p: Promise<unknown>) {
  try { await p; } catch (e) { const err = e as { cause?: { message?: string }; message?: string }; return err.cause?.message ?? err.message ?? ""; }
  return "";
}

async function seed(label: string) {
  const tenantId = randomUUID();
  const [identity] = await db.insert(identities).values({ email: `${label}-${tenantId}@test.axion`, name: label }).returning();
  const identityId = identity!.id;
  return withContext(db, { tenantId, identityId }, async (tx) => {
    await tx.insert(tenants).values({ id: tenantId, name: `Tenant ${label}`, slug: `itsm-${tenantId}` });
    await tx.insert(memberships).values({ tenantId, identityId, role: "admin" });
    const [item] = await tx.insert(catalogItems).values({ tenantId, name: "Acesso VPN", requiresApproval: true, approverId: identityId,
      fields: [{ key: "user", label: "Usuário", type: "text", required: true }] }).returning();
    const [ticket] = await tx.insert(tickets).values({ tenantId, subject: "Acesso VPN", type: "service_request", catalogItemId: item!.id, approvalStatus: "pending" }).returning();
    await tx.insert(ticketApprovals).values({ tenantId, ticketId: ticket!.id, approverId: identityId });
    const [p1] = await tx.insert(problems).values({ tenantId, title: "Lentidão recorrente" }).returning();
    const [p2] = await tx.insert(problems).values({ tenantId, title: "Falha de backup" }).returning();
    await tx.insert(problemTickets).values({ tenantId, problemId: p1!.id, ticketId: ticket!.id });
    const [rel] = await tx.insert(releases).values({ tenantId, name: "Pacote de dezembro" }).returning();
    const [chg] = await tx.insert(changes).values({ tenantId, title: "Atualizar SAP B1", releaseId: rel!.id, problemId: p1!.id }).returning();
    await tx.insert(changeApprovals).values({ tenantId, changeId: chg!.id, approverId: identityId });
    return { tenantId, identityId, itemId: item!.id, ticketId: ticket!.id, problemIds: [p1!.number, p2!.number], problemId: p1!.id, changeId: chg!.id, changeNumber: chg!.number, releaseNumber: rel!.number };
  });
}

let A: Awaited<ReturnType<typeof seed>>;
let B: Awaited<ReturnType<typeof seed>>;
beforeAll(async () => { A = await seed("itsm-a"); B = await seed("itsm-b"); });

describe("ITSM: isolamento e regras", () => {
  for (const [name, table] of Object.entries({ catalogItems, ticketApprovals, problems, problemTickets, releases, changes, changeApprovals })) {
    it(`${name}: tenant A só enxerga as próprias linhas`, async () => {
      const rows = await withContext(db, { tenantId: A.tenantId }, (tx) => tx.select().from(table));
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((r) => r.tenantId === A.tenantId)).toBe(true);
    });
    it(`${name}: sem tenant no contexto não devolve nada`, async () => {
      expect(await withContext(db, {}, (tx) => tx.select().from(table))).toEqual([]);
    });
  }

  it("numera por organização e por tipo", () => {
    expect(A.problemIds).toEqual([1, 2]);
    expect(B.problemIds).toEqual([1, 2]);
    expect(A.changeNumber).toBe(1);
    expect(A.releaseNumber).toBe(1);
  });

  it("não liga registros de outra organização", async () => {
    expect(await pgError(withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.insert(problemTickets).values({ tenantId: A.tenantId, problemId: A.problemId, ticketId: B.ticketId })))).toMatch(/foreign key/);
    expect(await pgError(withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.insert(changeApprovals).values({ tenantId: A.tenantId, changeId: A.changeId, approverId: B.identityId })))).toMatch(/foreign key/);
    expect(await pgError(withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.insert(tickets).values({ tenantId: A.tenantId, subject: "x", catalogItemId: B.itemId })))).toMatch(/foreign key/);
  });

  it("regras no banco: erro conhecido exige contorno, aprovação exige aprovador", async () => {
    expect(await pgError(withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.update(problems).set({ status: "known_error" }).where(eq(problems.id, A.problemId))))).toMatch(/check/);
    expect(await pgError(withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.insert(catalogItems).values({ tenantId: A.tenantId, name: "Sem aprovador", requiresApproval: true })))).toMatch(/check/);
    // aprovação: só status/comentário/data são editáveis
    expect(await pgError(withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.update(ticketApprovals).set({ approverId: A.identityId }).where(eq(ticketApprovals.ticketId, A.ticketId))))).toMatch(/permission denied/);
  });
});
