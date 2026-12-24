import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";

let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;

async function signup(tenantName: string) {
  const r = await request(http).post("/v1/auth/signup")
    .send({ tenantName, name: "Admin", email: `ins-${randomUUID()}@test.axion`, password: "senha-muito-segura-123" }).expect(201);
  return { auth: { Authorization: `Bearer ${r.body.token}` } };
}

beforeAll(async () => {
  const { createApp } = await import("../dist/app.factory.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
});
afterAll(async () => app?.close());

describe("Cockpit", () => {
  it("conta chamados, clientes e horas do tenant, e só dele", async () => {
    const A = await signup("Cockpit A");
    const B = await signup("Cockpit B");
    const c = await request(http).post("/v1/clients").set(A.auth).send({ name: "Cliente Um" }).expect(201);
    await request(http).post("/v1/clients").set(A.auth).send({ name: "Cliente Dois" }).expect(201);
    const t1 = await request(http).post("/v1/tickets").set(A.auth).send({ subject: "Um", clientOrgId: c.body.id, priority: "critical" }).expect(201);
    const t2 = await request(http).post("/v1/tickets").set(A.auth).send({ subject: "Dois", priority: "low" }).expect(201);
    for (const t of [t1, t2]) await request(http).post(`/v1/tickets/${t.body.id}/assume`).set(A.auth).expect(200);
    await request(http).post(`/v1/tickets/${t1.body.id}/time-entries`).set(A.auth).send({ minutes: 90 }).expect(201);
    await request(http).post(`/v1/tickets/${t1.body.id}/time-entries`).set(A.auth).send({ minutes: 30, billable: false }).expect(201);
    await request(http).patch(`/v1/tickets/${t2.body.id}`).set(A.auth).send({ version: t2.body.version + 1, status: "resolved" }).expect(200);
    await request(http).patch(`/v1/tickets/${t1.body.id}`).set(A.auth).send({ version: t1.body.version + 1, assigneeId: null }).expect(200);

    const r = await request(http).get("/v1/insights/cockpit").set(A.auth).expect(200);
    expect(r.body.tickets).toMatchObject({ open: 1, openedToday: 2, closedToday: 1, unassigned: 1, total: 2 });
    expect(r.body.tickets.byPriority).toMatchObject({ critical: 1, low: 0 });
    expect(r.body.clients).toMatchObject({ active: 2, total: 2 });
    expect(r.body.hours).toMatchObject({ today: 2, month: 2, monthBillable: 1.5 });
    expect(r.body.series).toHaveLength(14);
    expect(r.body.series.at(-1)).toMatchObject({ opened: 2, closed: 1 });
    expect(r.body.topClients[0]).toMatchObject({ name: "Cliente Um", open: 1 });
    expect(r.body.urgent[0]).toMatchObject({ subject: "Um" });
    // Painel redesenhado: 90 dias de histórico, backlog no fim de hoje = ativos, sem CSAT ainda.
    expect(r.body.history).toHaveLength(90);
    expect(r.body.history.at(-1)).toMatchObject({ opened: 2, closed: 1, hours: 2, backlog: 1 });
    expect(r.body.history[0].backlog).toBeNull();
    expect(r.body.resolution.resolved).toBe(1);
    expect(r.body.resolution.avgMinutes).toBeGreaterThanOrEqual(0);
    expect(r.body.csat).toMatchObject({ rated: 0, positive: null });
    expect(r.body.hours.prevMonthToDate).toBe(0);
    expect(r.body.topClients[0].trend).toHaveLength(14);
    expect(r.body.topClients[0].trend.at(-1)).toBe(1);
    // Atenção agora: crítico vem antes; o resolvido não aparece.
    expect(r.body.attention).toHaveLength(1);
    expect(r.body.attention[0]).toMatchObject({ subject: "Um", clientName: "Cliente Um" });
    // O prazo do crítico depende do relógio (horário comercial): perto do fim do expediente ele já vence em < 4h.
    expect(["critical", "due_soon"]).toContain(r.body.attention[0].reason);

    const other = await request(http).get("/v1/insights/cockpit").set(B.auth).expect(200);
    expect(other.body.tickets.total).toBe(0);
    expect(other.body.clients.total).toBe(0);
    expect(other.body.hours.month).toBe(0);
    expect(other.body.attention).toHaveLength(0);
    expect(other.body.topClients).toHaveLength(0);
  });
});
