import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import postgres from "postgres";

let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
const PASS = "senha-muito-segura-123";
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const owner = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });

beforeAll(async () => {
  const { createApp } = await import("../dist/app.factory.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
});
afterAll(async () => { await owner.end(); await app?.close(); });

async function signup(tenantName: string) {
  const email = `pf-${randomUUID()}@test.axion`;
  const r = await request(http).post("/v1/auth/signup").send({ tenantName, name: "Admin", email, password: PASS }).expect(201);
  return { email, auth: bearer(r.body.token), tenantId: r.body.tenantId as string };
}

describe("Console da plataforma", () => {
  it("só operador acessa; lista, cria, suspende e reativa tenants", async () => {
    const op = await signup("Operadora");
    const cliente = await signup("Cliente Alfa");
    await request(http).get("/v1/platform/tenants").set(cliente.auth).expect(403);
    expect((await request(http).get("/v1/auth/me").set(op.auth)).body.platformAdmin).toBe(false);

    await owner`INSERT INTO platform_admins (identity_id) SELECT id FROM identities WHERE email = ${op.email}`;
    expect((await request(http).get("/v1/auth/me").set(op.auth)).body.platformAdmin).toBe(true);
    const list = await request(http).get("/v1/platform/tenants").set(op.auth).expect(200);
    const alfa = list.body.find((t: { id: string }) => t.id === cliente.tenantId);
    expect(alfa).toMatchObject({ name: "Cliente Alfa", status: "active", members: 1, admins: 1 });
    const admins = await request(http).get(`/v1/platform/tenants/${cliente.tenantId}/admins`).set(op.auth).expect(200);
    expect(admins.body[0].email).toBe(cliente.email);

    // suspender: derruba sessão e bloqueia login nesse tenant
    await request(http).post(`/v1/platform/tenants/${cliente.tenantId}/suspend`).set(op.auth).expect(200);
    await request(http).get("/v1/tickets").set(cliente.auth).expect(401);
    const l = await request(http).post("/v1/auth/login").send({ email: cliente.email, password: PASS });
    expect(l.status).toBe(403);
    await request(http).post(`/v1/platform/tenants/${cliente.tenantId}/reactivate`).set(op.auth).expect(200);
    const l2 = await request(http).post("/v1/auth/login").send({ email: cliente.email, password: PASS }).expect(200);
    await request(http).get("/v1/tickets").set(bearer(l2.body.token)).expect(200);
    await request(http).post(`/v1/platform/tenants/${randomUUID()}/suspend`).set(op.auth).expect(404);

    // criar tenant com convite de admin
    const novo = await request(http).post("/v1/platform/tenants").set(op.auth).send({ name: "Cliente Beta", adminEmail: `beta-${randomUUID()}@test.axion` }).expect(201);
    expect(novo.body.inviteToken).toBeTruthy();
    const acc = await request(http).post(`/v1/auth/invitations/${novo.body.inviteToken}/accept`).send({ name: "Dono Beta", password: PASS }).expect(201);
    const me = await request(http).get("/v1/auth/me").set(bearer(acc.body.token)).expect(200);
    expect(me.body).toMatchObject({ role: "admin", tenant: { name: "Cliente Beta" }, platformAdmin: false });
    expect((await request(http).get("/v1/sla-policies").set(bearer(acc.body.token)).expect(200)).body).toHaveLength(1);
    // o operador não vira membro do tenant criado
    expect((await request(http).get("/v1/team/members").set(bearer(acc.body.token)).expect(200)).body).toHaveLength(1);

    await owner`DELETE FROM platform_admins WHERE identity_id IN (SELECT id FROM identities WHERE email = ${op.email})`;
    await request(http).get("/v1/platform/tenants").set(op.auth).expect(403);
  });
});
