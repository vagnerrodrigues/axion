import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { aiApprovals, aiRuns, createDb, identities, memberships, tenants, withContext } from "../src/index.js";
import { APP_URL, OWNER_URL } from "./env.js";

const { db, close } = createDb(APP_URL, { max: 2 });
const owner = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
afterAll(async () => { await close(); await owner.end(); });

async function pgError(p: Promise<unknown>) {
  try { await p; } catch (e) { const err = e as { cause?: { message?: string }; message?: string }; return err.cause?.message ?? err.message ?? ""; }
  return "";
}

async function seed(label: string) {
  const tenantId = randomUUID();
  const [identity] = await db.insert(identities).values({ email: `${label}-${tenantId}@test.axion`, name: label }).returning();
  const identityId = identity!.id;
  const ids = await withContext(db, { tenantId }, async (tx) => {
    await tx.insert(tenants).values({ id: tenantId, name: `Tenant ${label}`, slug: `ai-${tenantId}` });
    await tx.insert(memberships).values({ tenantId, identityId, role: "admin" });
    const [run] = await tx.insert(aiRuns).values({
      tenantId, kind: "ticket_triage", targetType: "ticket", targetId: randomUUID(), provider: "mock", model: "mock",
      promptVersion: "t1", status: "succeeded", output: { priority: "high" }, requestedBy: identityId,
    }).returning();
    const [ap] = await tx.insert(aiApprovals).values({
      tenantId, runId: run!.id, action: "ticket.apply_triage", targetType: "ticket", targetId: run!.targetId, payload: { priority: "high" },
    }).returning();
    return { runId: run!.id, approvalId: ap!.id };
  });
  return { tenantId, identityId, ...ids };
}

let A: Awaited<ReturnType<typeof seed>>;
let B: Awaited<ReturnType<typeof seed>>;
beforeAll(async () => { A = await seed("ai-a"); B = await seed("ai-b"); });

describe("AI Core: isolamento e governança", () => {
  for (const [name, table] of Object.entries({ aiRuns, aiApprovals })) {
    it(`${name}: tenant A só enxerga as próprias linhas`, async () => {
      const rows = await withContext(db, { tenantId: A.tenantId }, (tx) => tx.select().from(table));
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((r) => r.tenantId === A.tenantId)).toBe(true);
    });
    it(`${name}: sem tenant no contexto não devolve nada`, async () => {
      expect(await withContext(db, {}, (tx) => tx.select().from(table))).toEqual([]);
    });
  }

  it("aprovação não aponta para execução de outro tenant", async () => {
    const msg = await pgError(withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.insert(aiApprovals).values({ tenantId: A.tenantId, runId: B.runId, action: "x", targetType: "ticket", targetId: randomUUID(), payload: {} })));
    expect(msg).toMatch(/foreign key/);
  });

  it("só membro do tenant decide uma aprovação", async () => {
    const msg = await pgError(withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.update(aiApprovals).set({ status: "approved", decidedBy: B.identityId, decidedAt: new Date() }).where(eq(aiApprovals.id, A.approvalId))));
    expect(msg).toMatch(/foreign key/);
  });

  it("aprovação decidida precisa de data, e pendente não pode ter", async () => {
    const msg = await pgError(withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.update(aiApprovals).set({ status: "approved" }).where(eq(aiApprovals.id, A.approvalId))));
    expect(msg).toMatch(/check constraint/);
  });

  it("execução de IA é registro imutável para a aplicação", async () => {
    const msg = await pgError(withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.update(aiRuns).set({ status: "failed" }).where(eq(aiRuns.id, A.runId))));
    expect(msg).toMatch(/permission denied/);
  });

  it("não decide aprovação de outro tenant", async () => {
    const rows = await withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.update(aiApprovals).set({ status: "rejected", decidedBy: A.identityId, decidedAt: new Date() }).where(eq(aiApprovals.id, B.approvalId)).returning());
    expect(rows).toEqual([]);
  });
});
