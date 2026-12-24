import { randomUUID } from "node:crypto";
import postgres from "postgres";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";

/** Tempo em cada status: no chamado e no relatório por período, fila e responsável (ADR-031). */
let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
const owner = postgres(process.env.DATABASE_URL!, { max: 1 });
beforeAll(async () => {
  const { createApp } = await import("../dist/app.factory.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
});
afterAll(async () => { await app?.close(); await owner.end(); });

async function signup(name: string) {
  const r = await request(http).post("/v1/auth/signup").send({ tenantName: `Org ${name}`, name, email: `st-${randomUUID()}@test.axion`, password: "senha-muito-segura-123" }).expect(201);
  return { tenantId: r.body.tenantId as string, auth: { Authorization: `Bearer ${r.body.token}` } };
}

describe("Tempo em cada status", () => {
  let A: Awaited<ReturnType<typeof signup>>, B: Awaited<ReturnType<typeof signup>>, tech: { Authorization: string };
  let ticket = "", team = "", me = "";
  const report = (who: { Authorization: string }, q: string) => request(http).get(`/v1/reports/status-time?${q}`).set(who);
  const WEEK = "from=2026-11-02&to=2026-11-08"; // segunda a domingo
  const of = (r: { statuses: { status: string }[] }, s: string) => r.statuses.find((x) => x.status === s);

  beforeAll(async () => {
    A = await signup("Gestora"); B = await signup("Vizinha");
    const s = await signup("Técnico");
    await owner`INSERT INTO memberships (tenant_id, identity_id, role) SELECT ${A.tenantId}, identity_id, 'technician' FROM memberships WHERE tenant_id = ${s.tenantId}`;
    await request(http).post("/v1/auth/select-tenant").set(s.auth).send({ tenantId: A.tenantId }).expect(200);
    tech = s.auth;
    me = (await owner`SELECT identity_id FROM memberships WHERE tenant_id = ${A.tenantId} AND role = 'admin'`)[0]!.identity_id;
    team = (await request(http).post("/v1/teams").set(A.auth).send({ name: "SAP" }).expect(201)).body.id;
    // Seg a sex, 9h às 18h, no fuso de São Paulo (a política padrão da organização).
    const [cal] = await owner`INSERT INTO business_calendars (tenant_id, name, timezone, hours) VALUES (${A.tenantId}, 'Teste', 'America/Sao_Paulo',
      ${owner.json({ mon: [["09:00", "18:00"]], tue: [["09:00", "18:00"]], wed: [["09:00", "18:00"]], thu: [["09:00", "18:00"]], fri: [["09:00", "18:00"]] })}) RETURNING id`;
    await owner`UPDATE sla_policies SET calendar_id = ${cal!.id} WHERE tenant_id = ${A.tenantId} AND is_default`;
    ticket = (await request(http).post("/v1/tickets").set(A.auth).send({ subject: "Medir", assigneeId: me }).expect(201)).body.id;
    // Linha do tempo conhecida (UTC-3): seg 9h novo; seg 10h em atendimento; seg 17h aguardando cliente; qua 11h em atendimento com a equipe SAP; sex 18h resolvido.
    const spans = [["new", null, null, "02 09:00", "02 10:00"], ["open", me, null, "02 10:00", "02 17:00"], ["pending_customer", me, null, "02 17:00", "04 11:00"],
      ["open", me, team, "04 11:00", "06 18:00"], ["resolved", me, team, "06 18:00", null]] as const;
    await owner`DELETE FROM ticket_status_spans WHERE ticket_id = ${ticket}`;
    for (const [status, who, tm, a, b] of spans) await owner`INSERT INTO ticket_status_spans (tenant_id, ticket_id, status, assignee_id, team_id, entered_at, left_at)
      VALUES (${A.tenantId}, ${ticket}, ${status}, ${who}, ${tm}, ${`2026-11-${a}:00-03`}, ${b && `2026-11-${b}:00-03`})`;
  });

  it("no chamado: total por status, em tempo corrido e no horário de atendimento", async () => {
    const r = (await request(http).get(`/v1/tickets/${ticket}/status-time`).set(tech).expect(200)).body;
    expect(r.hasCalendar).toBe(true);
    expect(of(r, "new")).toMatchObject({ minutes: 60, businessMinutes: 60, entries: 1, current: false });
    // seg 17h a qua 11h: 42 h corridas; 1 h na segunda, 9 h na terça, 2 h na quarta
    expect(of(r, "pending_customer")).toMatchObject({ minutes: 42 * 60, businessMinutes: 12 * 60 });
    // 7 h na segunda; depois qua 7 h, qui 9 h, sex 9 h
    expect(of(r, "open")).toMatchObject({ minutes: (7 + 55) * 60, businessMinutes: (7 + 25) * 60, entries: 2 });
    expect(of(r, "resolved")).toMatchObject({ current: true });
    expect(r.spans).toHaveLength(5);
  });

  it("mudar o status pela API abre um trecho novo na hora", async () => {
    const t = (await request(http).post("/v1/tickets").set(A.auth).send({ subject: "Ao vivo" }).expect(201)).body;
    const m = (await request(http).patch(`/v1/tickets/${t.id}`).set(tech).send({ version: t.version, assigneeId: me }).expect(200)).body;
    await request(http).patch(`/v1/tickets/${t.id}`).set(tech).send({ version: m.version, status: "pending_vendor" }).expect(200);
    const r = (await request(http).get(`/v1/tickets/${t.id}/status-time`).set(tech).expect(200)).body;
    expect(r.statuses.map((s: { status: string; current: boolean }) => [s.status, s.current])).toEqual([["new", false], ["open", false], ["pending_vendor", true]]);
  });

  it("no relatório: média e total por status, por fila e por responsável, sem o que já terminou", async () => {
    const r = (await report(A.auth, WEEK).expect(200)).body;
    expect(r).toMatchObject({ tickets: 1, timezone: "America/Sao_Paulo" });
    expect(r.statuses.map((s: { status: string }) => s.status)).toEqual(["new", "open", "pending_customer", "pending_vendor", "on_hold"]);
    expect(of(r, "open")).toMatchObject({ tickets: 1, minutes: 62 * 60, businessMinutes: 32 * 60, avgBusinessMinutes: 32 * 60 });
    expect(of(r, "on_hold")).toMatchObject({ tickets: 0, avgMinutes: null });
    expect(r.byTeam.map((x: { name: string | null; statuses: { open: { businessMinutes: number } } }) => [x.name, x.statuses.open.businessMinutes])).toEqual([["SAP", 25 * 60], [null, 7 * 60]]);
    expect(r.byAssignee[0]).toMatchObject({ id: me, name: "Gestora", statuses: { pending_customer: { businessMinutes: 12 * 60 }, new: { tickets: 0 } } });
  });

  it("conta só o tempo dentro do período e respeita os filtros", async () => {
    const day = (await report(A.auth, "from=2026-11-03&to=2026-11-03").expect(200)).body;
    expect(of(day, "pending_customer")).toMatchObject({ minutes: 1440, businessMinutes: 540 });
    expect(of(day, "open")).toMatchObject({ tickets: 0 });
    expect(of((await report(A.auth, `${WEEK}&teamId=${team}`).expect(200)).body, "open")).toMatchObject({ businessMinutes: 25 * 60 });
    expect(of((await report(A.auth, `${WEEK}&assigneeId=none`).expect(200)).body, "new")).toMatchObject({ minutes: 60 });
    expect((await report(A.auth, "from=2026-10-01&to=2026-10-31").expect(200)).body.tickets).toBe(0);
    await report(A.auth, "from=2026-11-08&to=2026-11-02").expect(400);
    await report(A.auth, "from=2020-01-01&to=2026-11-02").expect(400);
  });

  it("técnico não vê o relatório; outra organização não vê nada", async () => {
    await report(tech, WEEK).expect(403);
    await request(http).get(`/v1/tickets/${ticket}/status-time`).set(B.auth).expect(404);
    expect((await report(B.auth, WEEK).expect(200)).body).toMatchObject({ tickets: 0, byTeam: [], byAssignee: [] });
    expect((await report(B.auth, `${WEEK}&teamId=${team}`).expect(200)).body.tickets).toBe(0);
  });
});
