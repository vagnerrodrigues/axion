import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";

let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
const PASS = "senha-muito-segura-123";
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

async function signup(tenantName: string) {
  const r = await request(http).post("/v1/auth/signup").send({ tenantName, name: "Admin", email: `fin-${randomUUID()}@test.axion`, password: PASS }).expect(201);
  const auth = bearer(r.body.token);
  const me = await request(http).get("/v1/auth/me").set(auth).expect(200);
  return { auth, id: me.body.identity.id as string };
}
async function addMember(admin: Record<string, string>, role: string) {
  const inv = await request(http).post("/v1/team/invitations").set(admin).send({ email: `fin-${randomUUID()}@test.axion`, role }).expect(201);
  const acc = await request(http).post(`/v1/auth/invitations/${inv.body.token}/accept`).send({ name: `Pessoa ${role}`, password: PASS }).expect(201);
  return bearer(acc.body.token);
}

beforeAll(async () => {
  const { createApp } = await import("../dist/app.factory.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
});
afterAll(async () => { await app?.close(); });

describe("Business: custos, banco de horas, fechamento e rentabilidade", () => {
  let A: Awaited<ReturnType<typeof signup>>;
  let tech: Record<string, string>;
  let manager: Record<string, string>;
  let contractId = "", code = "", ticketId = "";

  beforeAll(async () => {
    A = await signup("Consultoria Fin");
    tech = await addMember(A.auth, "technician");
    manager = await addMember(A.auth, "manager");
    const c = await request(http).post("/v1/clients").set(A.auth).send({ name: "Cliente Fin", taxId: `${Date.now()}` }).expect(201);
    code = `BH-${Date.now()}`;
    const k = await request(http).post("/v1/contracts").set(A.auth).send({
      clientOrgId: c.body.id, code, name: "Banco de horas", type: "hours_bank", startsOn: "2026-01-01",
      hoursIncluded: 10, recurringFee: 5000, overageRate: 300, rolloverHours: true,
    }).expect(201);
    contractId = k.body.id;
    await request(http).post("/v1/sla-policies").set(A.auth).send({ name: "P", isDefault: true, targets: [{ priority: "medium", firstResponseMinutes: 60, resolutionMinutes: 480 }] });
    const t = await request(http).post("/v1/tickets").set(A.auth).send({ subject: "Rotina mensal", priority: "medium", contractId, assigneeId: A.id }).expect(201);
    ticketId = t.body.id;
  });

  it("só admin e gestor acessam a área; custo/hora é gravado no apontamento", async () => {
    await request(http).get("/v1/business/costs").set(tech).expect(403);
    await request(http).get("/v1/business/hour-banks").set(tech).expect(403);
    await request(http).get("/v1/business/costs").set(manager).expect(200);
    await request(http).put(`/v1/business/costs/${A.id}`).set(A.auth).send({ hourlyCost: -1 }).expect(400);
    const r = await request(http).put(`/v1/business/costs/${A.id}`).set(A.auth).send({ hourlyCost: 100 }).expect(200);
    expect(r.body.hourlyCost).toBe("100.00");
    const list = await request(http).get("/v1/business/costs").set(A.auth).expect(200);
    expect(list.body.find((p: { identityId: string }) => p.identityId === A.id).hourlyCost).toBe("100.00");

    // jan: 6h; fev: 16h (10 incluídas + 4 de saldo = 14 → 2h de excedente)
    const e = await request(http).post(`/v1/tickets/${ticketId}/time-entries`).set(A.auth).send({ minutes: 360, workDate: "2026-01-10" }).expect(201);
    expect(e.body.costRate).toBe("100.00");
    await request(http).post(`/v1/tickets/${ticketId}/time-entries`).set(A.auth).send({ minutes: 960, workDate: "2026-02-10" }).expect(201);
    // custo novo não reescreve o passado
    await request(http).put(`/v1/business/costs/${A.id}`).set(A.auth).send({ hourlyCost: 200 }).expect(200);
  });

  it("extrato com saldo transportado, excedente e avulsos", async () => {
    await request(http).post(`/v1/business/contracts/${contractId}/adjustments`).set(A.auth).send({ effectiveOn: "2026-03-05", hours: 5, reason: "x" }).expect(400);
    await request(http).post(`/v1/business/contracts/${contractId}/adjustments`).set(A.auth)
      .send({ effectiveOn: "2026-03-05", hours: 5, reason: "Pacote extra comprado" }).expect(201);
    const s = await request(http).get(`/v1/business/contracts/${contractId}/statement`).set(A.auth).expect(200);
    const byStart = Object.fromEntries(s.body.periods.map((p: { periodStart: string }) => [p.periodStart, p]));
    expect(byStart["2026-01-01"]).toMatchObject({ usedHours: 6, carriedOut: 4, overageHours: 0, revenue: 5000, cost: 600, status: "open" });
    expect(byStart["2026-02-01"]).toMatchObject({ carriedIn: 4, usedHours: 16, overageHours: 2, carriedOut: 0, revenue: 5600, cost: 1600 });
    expect(byStart["2026-03-01"]).toMatchObject({ adjustmentHours: 5, balance: 15 });
    expect(s.body.adjustments).toHaveLength(1);
    const banks = await request(http).get("/v1/business/hour-banks").set(manager).expect(200);
    const mine = banks.body.find((b: { contractId: string }) => b.contractId === contractId);
    expect(mine.pendingClose).toBeGreaterThanOrEqual(3);
  });

  it("fechamento trava os apontamentos do período e gera CSV", async () => {
    const pre = await request(http).get("/v1/business/closing?month=2026-02").set(A.auth).expect(200);
    expect(pre.body.find((r: { contractId: string }) => r.contractId === contractId).status).toBe("open");
    await request(http).post(`/v1/business/contracts/${contractId}/close`).set(tech).send({ periodStart: "2026-02-01" }).expect(403);
    const c = await request(http).post(`/v1/business/contracts/${contractId}/close`).set(manager).send({ periodStart: "2026-02-01" }).expect(200);
    expect(c.body.closed).toEqual(["2026-01-01", "2026-02-01"]);
    await request(http).post(`/v1/business/contracts/${contractId}/close`).set(A.auth).send({ periodStart: "2026-02-01" }).expect(409);

    // período fechado não aceita novos apontamentos nem avulsos
    const t = await request(http).post(`/v1/tickets/${ticketId}/time-entries`).set(A.auth).send({ minutes: 30, workDate: "2026-01-20" }).expect(409);
    expect(t.body.code).toBe("period_closed");
    const a = await request(http).post(`/v1/business/contracts/${contractId}/adjustments`).set(A.auth).send({ effectiveOn: "2026-02-02", hours: 1, reason: "Tentativa" }).expect(409);
    expect(a.body.code).toBe("period_closed");

    const csv = await request(http).get("/v1/business/closing.csv?month=2026-02").set(A.auth).expect(200);
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.text.startsWith("\uFEFFcliente;")).toBe(true);
    expect(csv.text).toContain(`;${code};`);
    expect(csv.text).toContain("5600.00");
  });

  it("reabre só o último fechado e só com admin", async () => {
    await request(http).post(`/v1/business/contracts/${contractId}/reopen`).set(manager).send({ periodStart: "2026-02-01" }).expect(403);
    const r = await request(http).post(`/v1/business/contracts/${contractId}/reopen`).set(A.auth).send({ periodStart: "2026-01-01" }).expect(409);
    expect(r.body.code).toBe("not_latest_closed");
    await request(http).post(`/v1/business/contracts/${contractId}/reopen`).set(A.auth).send({ periodStart: "2026-02-01" }).expect(200);
    await request(http).post(`/v1/tickets/${ticketId}/time-entries`).set(A.auth).send({ minutes: 60, workDate: "2026-02-20" }).expect(201);
  });

  it("rentabilidade por cliente e pessoa usa o custo gravado", async () => {
    const p = await request(http).get("/v1/business/profitability?from=2026-01&to=2026-02").set(manager).expect(200);
    const k = p.body.clients.find((x: { clientName: string }) => x.clientName === "Cliente Fin");
    // fev agora com 17h: 14 disponíveis → 3h de excedente (5000 + 900); jan fechado (5000)
    expect(k.revenue).toBe(10900);
    // 6h e 16h a 100 + 1h a 200 (custo novo)
    expect(k.cost).toBe(2400);
    expect(k.margin).toBe(8500);
    expect(p.body.people.find((x: { identityId: string }) => x.identityId === A.id).hours).toBe(23);
  });
});
