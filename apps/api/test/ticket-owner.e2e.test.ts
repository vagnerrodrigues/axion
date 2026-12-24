import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";

/** Sem responsável, a equipe só lê o chamado. Regras em docs/adr/032-responsavel-para-interagir.md. */
let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
const owner = postgres(process.env.DATABASE_URL!, { max: 1 });
const PASS = "senha-muito-segura-123";
type Auth = { Authorization: string };
const bearer = (t: string): Auth => ({ Authorization: `Bearer ${t}` });

beforeAll(async () => {
  process.env.ATTACHMENTS_DIR = await mkdtemp(join(tmpdir(), "axion-owner-"));
  const { createApp } = await import("../dist/app.factory.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
});
afterAll(async () => { await app?.close(); await owner.end(); });

async function signup(tenantName: string, name: string) {
  const r = await request(http).post("/v1/auth/signup").send({ tenantName, name, email: `own-${randomUUID()}@test.axion`, password: PASS }).expect(201);
  return { tenantId: r.body.tenantId as string, auth: bearer(r.body.token) };
}

describe("Responsável obrigatório para interagir", () => {
  let A: Awaited<ReturnType<typeof signup>>;
  let caio: Auth, dani: Auth, ana: Auth, B: Auth;
  let caioId = "", daniId = "", clientId = "";
  const get = async (who: Auth, url: string) => (await request(http).get(url).set(who).expect(200)).body;
  const post = (who: Auth, url: string, body: object = {}) => request(http).post(url).set(who).send(body);
  const open = async () => (await post(A.auth, "/v1/tickets", { subject: "Sem dono", clientOrgId: clientId }).expect(201)).body.id as string;
  const patch = async (who: Auth, id: string, body: object) => {
    const { version } = await get(A.auth, `/v1/tickets/${id}`);
    return request(http).patch(`/v1/tickets/${id}`).set(who).send({ version, ...body });
  };
  const upload = (who: Auth, id: string) => request(http).post(`/v1/tickets/${id}/attachments?name=a.txt`).set(who).set("Content-Type", "application/octet-stream").send(Buffer.from("x"));
  const colleague = async (name: string) => {
    const s = await signup("Temp", name);
    const [m] = await owner`INSERT INTO memberships (tenant_id, identity_id, role)
      SELECT ${A.tenantId}, identity_id, 'technician' FROM memberships WHERE tenant_id = ${s.tenantId} RETURNING identity_id`;
    await post(s.auth, "/v1/auth/select-tenant", { tenantId: A.tenantId }).expect(200);
    return [s.auth, m!.identity_id as string] as const;
  };
  /** Toda interação da equipe, menos encaminhar. */
  const interactions = (who: Auth, id: string) => [
    ["resposta", () => post(who, `/v1/tickets/${id}/messages`, { body: "oi" })],
    ["nota interna", () => post(who, `/v1/tickets/${id}/messages`, { body: "nota", visibility: "internal" })],
    ["horas", () => post(who, `/v1/tickets/${id}/time-entries`, { minutes: 15 })],
    ["anexo", () => upload(who, id)],
    ["status", () => patch(who, id, { status: "on_hold" })],
    ["prioridade", () => patch(who, id, { priority: "high" })],
  ] as const;

  beforeAll(async () => {
    A = await signup("Prestador Dono", "Gestora");
    [caio, caioId] = await colleague("Téc Caio");
    [dani, daniId] = await colleague("Téc Dani");
    B = (await signup("Outro Prestador", "Beto")).auth;
    clientId = (await post(A.auth, "/v1/clients", { name: "Metalúrgica Sul" }).expect(201)).body.id;
    const c = (await post(A.auth, `/v1/clients/${clientId}/contacts`, { name: "Ana", email: `${randomUUID()}@cliente.com` }).expect(201)).body.id;
    const inv = await post(A.auth, `/v1/contacts/${c}/portal-invite`).expect(201);
    ana = bearer((await post({} as Auth, `/v1/auth/invitations/${inv.body.token}/accept`, { name: "Ana", password: PASS }).expect(201)).body.token);
  });

  it("sem responsável recusa toda interação, até do administrador, e nada é gravado", async () => {
    const id = await open();
    for (const who of [caio, A.auth]) for (const [what, call] of interactions(who, id)) {
      const r = await call();
      expect([what, r.status, r.body.code]).toEqual([what, 409, "assignee_required"]);
    }
    expect(await get(caio, `/v1/tickets/${id}`)).toMatchObject({ status: "new", priority: "medium", assigneeId: null, messages: [], timeEntries: [] });
    expect((await owner`SELECT 1 FROM ticket_attachments WHERE ticket_id = ${id}`).length).toBe(0);
  });

  it("quem assume passa a interagir, e os demais também, sem virar responsável", async () => {
    const id = await open();
    expect((await post(caio, `/v1/tickets/${id}/assume`).expect(200)).body).toEqual({ id, assigneeId: caioId });
    for (const who of [caio, dani]) for (const [what, call] of interactions(who, id)) expect([what, (await call()).status < 300]).toEqual([what, true]);
    expect((await get(dani, `/v1/tickets/${id}`)).assigneeId).toBe(caioId);
    // repetir não muda nada nem duplica o histórico
    await post(caio, `/v1/tickets/${id}/assume`).expect(200);
    const h = (await get(caio, `/v1/tickets/${id}/history`)).filter((e: { metadata: { assumed?: boolean } }) => e.metadata?.assumed);
    expect(h).toMatchObject([{ action: "ticket.updated", actorName: "Téc Caio" }]);
  });

  it("dois assumindo ao mesmo tempo: fica com um, o outro é avisado de quem foi e segue interagindo", async () => {
    for (let i = 0; i < 5; i++) {
      const id = await open();
      const rs = await Promise.all([post(caio, `/v1/tickets/${id}/assume`), post(dani, `/v1/tickets/${id}/assume`)]);
      expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
      const caioWon = rs[0].status === 200;
      expect(rs[caioWon ? 1 : 0].body).toMatchObject({ code: "already_assigned", assigneeId: caioWon ? caioId : daniId, assigneeName: caioWon ? "Téc Caio" : "Téc Dani" });
      expect((await get(A.auth, `/v1/tickets/${id}`)).assigneeId).toBe(caioWon ? caioId : daniId);
      await post(caioWon ? dani : caio, `/v1/tickets/${id}/messages`, { body: "ajudo" }).expect(201);
    }
  });

  it("encaminhar não exige responsável; retirar o responsável trava de novo", async () => {
    const id = await open();
    const team = (await post(A.auth, "/v1/teams", { name: "Fiscal" }).expect(201)).body.id;
    expect((await patch(A.auth, id, { teamId: team })).status).toBe(200);
    expect((await patch(A.auth, id, { assigneeId: daniId, priority: "high" })).status).toBe(200);
    await post(caio, `/v1/tickets/${id}/messages`, { body: "oi" }).expect(201);
    const time = (await post(caio, `/v1/tickets/${id}/time-entries`, { minutes: 30 }).expect(201)).body.id;
    expect((await patch(A.auth, id, { assigneeId: null })).status).toBe(200);
    await post(caio, `/v1/tickets/${id}/messages`, { body: "oi" }).expect(409);
    await request(http).patch(`/v1/tickets/${id}/time-entries/${time}`).set(caio).send({ minutes: 45 }).expect(409);
    await request(http).delete(`/v1/tickets/${id}/time-entries/${time}`).set(caio).expect(409);
  });

  it("o cliente segue escrevendo sem responsável, mas não assume; outra organização não enxerga", async () => {
    const id = (await post(ana, "/v1/portal/tickets", { subject: "Erro" }).expect(201)).body.id;
    await post(ana, `/v1/portal/tickets/${id}/messages`, { body: "Alguém?" }).expect(201);
    await post(ana, `/v1/tickets/${id}/assume`).expect(403);
    await post(B, `/v1/tickets/${id}/assume`).expect(404);
    expect((await get(A.auth, `/v1/tickets/${id}`)).assigneeId).toBeNull();
  });
});
