import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { aiJobs, createDb, tenants, tickets, withContext } from "../src/index.js";
import { APP_URL, OWNER_URL } from "./env.js";

// A fila é uma só no banco, então nada mais pode enfileirar durante este arquivo: o turbo.json roda os
// testes da API (que abrem chamados) só depois dos testes deste pacote.
const { db, close } = createDb(APP_URL, { max: 3 });
const owner = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
afterAll(async () => { await owner`DELETE FROM ai_jobs`; await close(); await owner.end(); });

async function pgError(p: Promise<unknown>) {
  try { await p; } catch (e) { const err = e as { cause?: { message?: string }; message?: string }; return err.cause?.message ?? err.message ?? ""; }
  return "";
}
async function seed(label: string) {
  const tenantId = randomUUID();
  const ticketId = await withContext(db, { tenantId }, async (tx) => {
    await tx.insert(tenants).values({ id: tenantId, name: label, slug: `job-${tenantId}` });
    const [t] = await tx.insert(tickets).values({ tenantId, subject: label, createdByType: "system" } as never).returning();
    return t!.id;
  });
  return { tenantId, ticketId };
}
const enqueue = (s: { tenantId: string; ticketId: string }) => withContext(db, { tenantId: s.tenantId }, (tx) =>
  tx.insert(aiJobs).values({ tenantId: s.tenantId, ticketId: s.ticketId, kind: "ticket_triage" }));
const claim = () => withContext(db, {}, (tx) => tx.execute(sql`SELECT * FROM ai_jobs_claim(20)`)) as unknown as Promise<{ tenant_id: string; ticket_id: string; attempts: number }[]>;

let A: Awaited<ReturnType<typeof seed>>;
let B: Awaited<ReturnType<typeof seed>>;
beforeAll(async () => { A = await seed("job-a"); B = await seed("job-b"); });
beforeEach(async () => { await owner`DELETE FROM ai_jobs`; await enqueue(A); await enqueue(B); });

describe("ai_jobs: isolamento e fila", () => {
  it("tenant A só enxerga a própria fila; sem contexto, nada", async () => {
    const rows = await withContext(db, { tenantId: A.tenantId }, (tx) => tx.select().from(aiJobs));
    expect(rows.map((r) => r.ticketId)).toEqual([A.ticketId]);
    expect(await withContext(db, {}, (tx) => tx.select().from(aiJobs))).toEqual([]);
  });

  it("não altera trabalho de outro tenant, nem aponta para chamado alheio", async () => {
    const upd = await withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.update(aiJobs).set({ reason: "x" }).where(eq(aiJobs.ticketId, B.ticketId)).returning());
    expect(upd).toEqual([]);
    await owner`DELETE FROM ai_jobs`;
    expect(await pgError(enqueue({ tenantId: A.tenantId, ticketId: B.ticketId }))).toMatch(/foreign key/);
  });

  it("um trabalho por chamado", async () => {
    expect(await pgError(enqueue(A))).toMatch(/unique/);
  });

  it("duas réplicas não reservam o mesmo chamado", async () => {
    const [x, y] = await Promise.all([claim(), claim()]);
    const ids = [...x, ...y].map((j) => j.ticket_id).sort();
    expect(ids).toEqual([A.ticketId, B.ticketId].sort());
    expect(await claim()).toHaveLength(0);
  });

  it("reserva vencida volta para a fila e, depois da 3ª tentativa, vira falha", async () => {
    await claim();
    await owner`UPDATE ai_jobs SET run_after = now() - interval '1 second'`;
    expect((await claim()).map((j) => j.attempts)).toEqual([2, 2]);
    await owner`UPDATE ai_jobs SET run_after = now() - interval '1 second', attempts = 3`;
    expect(await claim()).toHaveLength(0);
    expect(await owner`SELECT DISTINCT status, reason FROM ai_jobs`).toEqual([{ status: "failed", reason: "max_attempts" }]);
  });

  it("organização suspensa não roda; fila com mais de 24 h é descartada", async () => {
    await owner`UPDATE tenants SET status = 'suspended', suspended_at = now() WHERE id = ${A.tenantId}`;
    await owner`UPDATE ai_jobs SET created_at = now() - interval '25 hours' WHERE tenant_id = ${B.tenantId}`;
    expect(await claim()).toHaveLength(0);
    await owner`UPDATE tenants SET status = 'active', suspended_at = NULL WHERE id = ${A.tenantId}`;
    const [b] = await owner`SELECT status, reason FROM ai_jobs WHERE tenant_id = ${B.tenantId}`;
    expect(b).toEqual({ status: "skipped", reason: "expired" });
  });
});
