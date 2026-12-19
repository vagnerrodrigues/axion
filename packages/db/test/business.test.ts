import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  clientOrgs, contractHourAdjustments, contractPeriods, contracts, createDb, identities, memberCosts, memberships, tenants, timeEntries, withContext,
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
    await tx.insert(tenants).values({ id: tenantId, name: `Tenant ${label}`, slug: `biz-${tenantId}` });
    await tx.insert(memberships).values({ tenantId, identityId, role: "admin" });
    const [client] = await tx.insert(clientOrgs).values({ tenantId, name: `Cliente ${label}`, taxId: `tax-${tenantId}` }).returning();
    const [contract] = await tx.insert(contracts).values({
      tenantId, clientOrgId: client!.id, code: "BH-1", name: "Banco", type: "hours_bank", startsOn: "2026-01-01", hoursIncluded: "10",
    }).returning();
    await tx.insert(memberCosts).values({ tenantId, identityId, hourlyCost: "100.00", updatedBy: identityId });
    await tx.insert(contractHourAdjustments).values({ tenantId, contractId: contract!.id, effectiveOn: "2026-01-05", hours: "2", reason: "Ajuste", createdBy: identityId });
    await tx.insert(timeEntries).values({ tenantId, identityId, contractId: contract!.id, clientOrgId: client!.id, workDate: "2026-01-10", minutes: 60 });
    await tx.insert(contractPeriods).values({
      tenantId, contractId: contract!.id, periodStart: "2026-01-01", periodEnd: "2026-01-31", includedHours: "10", carriedIn: "0", adjustmentHours: "2",
      usedHours: "1", totalHours: "1", overageHours: "0", carriedOut: "0", revenue: "0", cost: "100", currency: "BRL", closedBy: identityId,
    });
    return { tenantId, identityId, contractId: contract!.id, clientId: client!.id };
  });
}

let A: Awaited<ReturnType<typeof seed>>;
let B: Awaited<ReturnType<typeof seed>>;
beforeAll(async () => { A = await seed("biz-a"); B = await seed("biz-b"); });

describe("Business: isolamento e trava de período", () => {
  for (const [name, table] of Object.entries({ memberCosts, contractHourAdjustments, contractPeriods })) {
    it(`${name}: tenant A só enxerga as próprias linhas`, async () => {
      const rows = await withContext(db, { tenantId: A.tenantId }, (tx) => tx.select().from(table));
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((r) => r.tenantId === A.tenantId)).toBe(true);
    });
    it(`${name}: sem tenant no contexto não devolve nada`, async () => {
      expect(await withContext(db, {}, (tx) => tx.select().from(table))).toEqual([]);
    });
  }

  it("não referencia contrato ou pessoa de outro tenant", async () => {
    expect(await pgError(withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.insert(contractHourAdjustments).values({ tenantId: A.tenantId, contractId: B.contractId, effectiveOn: "2026-02-01", hours: "1", reason: "Cruzado" })))).toMatch(/foreign key/);
    expect(await pgError(withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.insert(memberCosts).values({ tenantId: A.tenantId, identityId: B.identityId, hourlyCost: "1" })))).toMatch(/foreign key/);
    expect(await pgError(withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.insert(contractHourAdjustments).values({ tenantId: B.tenantId, contractId: B.contractId, effectiveOn: "2026-02-01", hours: "1", reason: "Outro" })))).toMatch(/row-level security/);
  });

  it("avulso exige horas diferentes de zero e motivo", async () => {
    expect(await pgError(withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.insert(contractHourAdjustments).values({ tenantId: A.tenantId, contractId: A.contractId, effectiveOn: "2026-02-01", hours: "0", reason: "Zero" })))).toMatch(/check/);
  });

  it("apontamento em período fechado é bloqueado; aprovação continua permitida", async () => {
    const msg = await pgError(withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.insert(timeEntries).values({ tenantId: A.tenantId, identityId: A.identityId, contractId: A.contractId, workDate: "2026-01-20", minutes: 30 })));
    expect(msg).toMatch(/period_closed/);
    expect(await pgError(withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.update(timeEntries).set({ minutes: 90 }).where(eq(timeEntries.contractId, A.contractId))))).toMatch(/period_closed/);
    expect(await pgError(withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.delete(timeEntries).where(eq(timeEntries.contractId, A.contractId))))).toMatch(/period_closed/);
    await withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.update(timeEntries).set({ approvedBy: A.identityId, approvedAt: new Date() }).where(eq(timeEntries.contractId, A.contractId)));
    // fora do período fechado segue normal
    await withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.insert(timeEntries).values({ tenantId: A.tenantId, identityId: A.identityId, contractId: A.contractId, workDate: "2026-02-03", minutes: 30 }));
  });
});
