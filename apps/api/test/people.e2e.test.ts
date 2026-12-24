import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";

let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
const PASS = "senha-muito-segura-123";

async function signup(tenantName: string) {
  const r = await request(http).post("/v1/auth/signup").send({ tenantName, name: "Admin", email: `ppl-${randomUUID()}@test.axion`, password: PASS }).expect(201);
  return { Authorization: `Bearer ${r.body.token}` };
}

beforeAll(async () => {
  const { createApp } = await import("../dist/app.factory.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
});
afterAll(async () => { await app?.close(); });

describe("Empresas > Pessoas", () => {
  let A: Record<string, string>;
  let acme = "", beta = "", ana = "", ticketId = "";

  beforeAll(async () => {
    A = await signup("Prestador Pessoas");
    acme = (await request(http).post("/v1/clients").set(A).send({ name: "Acme Ltda" }).expect(201)).body.id;
    beta = (await request(http).post("/v1/clients").set(A).send({ name: "Beta SA" }).expect(201)).body.id;
    ana = (await request(http).post(`/v1/clients/${acme}/contacts`).set(A).send({ name: "Ana Souza", email: `ana-${randomUUID()}@acme.com`, jobTitle: "Controller" }).expect(201)).body.id;
    await request(http).post(`/v1/clients/${beta}/contacts`).set(A).send({ name: "Bruno Lima" }).expect(201);
  });

  it("lista pessoas com a empresa, com busca e filtro por empresa", async () => {
    const all = await request(http).get("/v1/contacts").set(A).expect(200);
    expect(all.body).toHaveLength(2);
    expect(all.body.find((p: { id: string }) => p.id === ana)).toMatchObject({ clientName: "Acme Ltda", openTickets: 0 });
    const byCompany = await request(http).get(`/v1/contacts?clientId=${beta}`).set(A).expect(200);
    expect(byCompany.body.map((p: { name: string }) => p.name)).toEqual(["Bruno Lima"]);
    const byText = await request(http).get("/v1/contacts?q=acme").set(A).expect(200);
    expect(byText.body.map((p: { id: string }) => p.id)).toEqual([ana]);
  });

  it("chamado aberto pela pessoa herda a empresa dela", async () => {
    const t = await request(http).post("/v1/tickets").set(A).send({ subject: "Erro no fechamento", contactId: ana }).expect(201);
    expect(t.body.clientOrgId).toBe(acme);
    ticketId = t.body.id;
    const mismatch = await request(http).post("/v1/tickets").set(A).send({ subject: "x", contactId: ana, clientOrgId: beta }).expect(400);
    expect(mismatch.body.code).toBe("contact_client_mismatch");
    const list = await request(http).get(`/v1/tickets?contactId=${ana}`).set(A).expect(200);
    expect(list.body.items[0]).toMatchObject({ id: ticketId, clientName: "Acme Ltda", contactName: "Ana Souza" });
    const d = await request(http).get(`/v1/tickets/${ticketId}`).set(A).expect(200);
    expect(d.body.client.name).toBe("Acme Ltda");
    expect(d.body.contact).toMatchObject({ id: ana, jobTitle: "Controller" });
    const p = await request(http).get(`/v1/contacts/${ana}`).set(A).expect(200);
    expect(p.body).toMatchObject({ clientName: "Acme Ltda", openTickets: 1 });
    expect(p.body.tickets[0].id).toBe(ticketId);
    const company = await request(http).get(`/v1/clients/${acme}`).set(A).expect(200);
    expect(company.body.contacts[0]).toMatchObject({ id: ana, openTickets: 1 });
  });

  it("pessoa muda de empresa sem reescrever chamados antigos", async () => {
    await request(http).patch(`/v1/contacts/${ana}`).set(A).send({ clientOrgId: randomUUID() }).expect(400);
    const r = await request(http).patch(`/v1/contacts/${ana}`).set(A).send({ clientOrgId: beta, phone: "+55 11 99999-0000" }).expect(200);
    expect(r.body.clientOrgId).toBe(beta);
    await request(http).post(`/v1/tickets/${ticketId}/assume`).set(A).expect(200);
    const old = await request(http).get(`/v1/tickets/${ticketId}`).set(A).expect(200);
    expect(old.body.clientOrgId).toBe(acme);
    // trocar a pessoa do chamado leva a empresa junto
    const u = await request(http).patch(`/v1/tickets/${ticketId}`).set(A).send({ version: old.body.version, contactId: ana }).expect(200);
    expect(u.body.clientOrgId).toBe(beta);
  });

  it("inativa sem apagar e não aceita pessoa de outra organização", async () => {
    await request(http).patch(`/v1/contacts/${ana}`).set(A).send({ status: "inactive" }).expect(200);
    expect((await request(http).get("/v1/contacts").set(A).expect(200)).body).toHaveLength(1);
    expect((await request(http).get("/v1/contacts?status=all").set(A).expect(200)).body).toHaveLength(2);
    const B = await signup("Outro prestador");
    await request(http).get(`/v1/contacts/${ana}`).set(B).expect(404);
    await request(http).patch(`/v1/contacts/${ana}`).set(B).send({ name: "Invasor" }).expect(404);
    const x = await request(http).post("/v1/tickets").set(B).send({ subject: "x", contactId: ana }).expect(400);
    expect(x.body.code).toBe("invalid_reference");
  });
});
