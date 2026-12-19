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

  it("conta master sem organização entra direto no console", async () => {
    const email = `master-${randomUUID()}@test.axion`;
    const { hash } = await import("@node-rs/argon2");
    await owner`INSERT INTO identities (email, name, password_hash) VALUES (${email}, 'Master', ${await hash(PASS)})`;
    expect((await request(http).post("/v1/auth/login").send({ email, password: PASS })).body.code).toBe("no_tenant");
    await owner`INSERT INTO platform_admins (identity_id) SELECT id FROM identities WHERE email = ${email}`;
    const l = await request(http).post("/v1/auth/login").send({ email, password: PASS }).expect(200);
    expect(l.body.status).toBe("platform");
    const me = await request(http).get("/v1/auth/me").set(bearer(l.body.token)).expect(200);
    expect(me.body).toMatchObject({ tenant: null, platformAdmin: true });
    await request(http).get("/v1/platform/tenants").set(bearer(l.body.token)).expect(200);
    expect((await request(http).get("/v1/tickets").set(bearer(l.body.token)).expect(403)).body.code).toBe("tenant_not_selected");
  });

  it("cadastro público vira solicitação; operador aprova ou recusa", async () => {
    const op = await signup("Operadora Req");
    await owner`INSERT INTO platform_admins (identity_id) SELECT id FROM identities WHERE email = ${op.email}`;
    process.env.SIGNUP_MODE = "approval";
    try {
      const email = `req-${randomUUID()}@test.axion`;
      const r = await request(http).post("/v1/auth/signup").send({ tenantName: "Consultoria Gama", name: "Gama", email, password: PASS }).expect(202);
      expect(r.body).toEqual({ status: "pending" });
      expect(r.headers["set-cookie"]).toBeUndefined();
      expect((await request(http).post("/v1/auth/login").send({ email, password: PASS }).expect(403)).body.code).toBe("tenant_pending");

      const pend = await request(http).get("/v1/platform/requests?status=pending").set(op.auth).expect(200);
      const mine = pend.body.find((x: { requester: { email: string } }) => x.requester.email === email);
      expect(mine).toMatchObject({ organizationName: "Consultoria Gama", status: "pending" });
      await request(http).get("/v1/platform/requests").set(bearer("x")).expect(401);

      const a = await request(http).post(`/v1/platform/requests/${mine.id}/approve`).set(op.auth).expect(200);
      await request(http).post(`/v1/platform/requests/${mine.id}/approve`).set(op.auth).expect(404);
      const l = await request(http).post("/v1/auth/login").send({ email, password: PASS }).expect(200);
      expect(l.body).toMatchObject({ status: "ok", tenantId: a.body.tenantId });
      const me = await request(http).get("/v1/auth/me").set(bearer(l.body.token)).expect(200);
      expect(me.body).toMatchObject({ role: "admin", tenant: { name: "Consultoria Gama" } });

      const email2 = `req-${randomUUID()}@test.axion`;
      await request(http).post("/v1/auth/signup").send({ tenantName: "Recusada", name: "Rec", email: email2, password: PASS }).expect(202);
      const p2 = await request(http).get("/v1/platform/requests?status=pending").set(op.auth).expect(200);
      const r2 = p2.body.find((x: { requester: { email: string } }) => x.requester.email === email2);
      await request(http).post(`/v1/platform/requests/${r2.id}/reject`).set(op.auth).expect(200);
      expect((await request(http).post("/v1/auth/login").send({ email: email2, password: PASS }).expect(403)).body.code).toBe("tenant_rejected");

      process.env.SIGNUP_MODE = "closed";
      await request(http).post("/v1/auth/signup").send({ tenantName: "Fechado", name: "Fec", email: `x-${randomUUID()}@test.axion`, password: PASS }).expect(403);
    } finally {
      process.env.SIGNUP_MODE = "open";
    }
  });

  it("operador com senha inicial troca antes e precisa de MFA para usar o Console", async () => {
    const email = `master2-${randomUUID()}@test.axion`;
    const { hash } = await import("@node-rs/argon2");
    await owner`INSERT INTO identities (email, name, password_hash, must_change_password) VALUES (${email}, 'Master', ${await hash(PASS)}, true)`;
    await owner`INSERT INTO platform_admins (identity_id) SELECT id FROM identities WHERE email = ${email}`;
    const l = await request(http).post("/v1/auth/login").send({ email, password: PASS }).expect(200);
    const auth = bearer(l.body.token);
    expect((await request(http).get("/v1/auth/me").set(auth)).body.identity.mustChangePassword).toBe(true);
    expect((await request(http).get("/v1/platform/tenants").set(auth).expect(403)).body.code).toBe("password_change_required");
    await request(http).post("/v1/auth/password").set(auth).send({ currentPassword: PASS, newPassword: "outra-senha-segura-789" }).expect(204);
    await request(http).get("/v1/platform/tenants").set(auth).expect(200);
    process.env.PLATFORM_REQUIRE_MFA = "true";
    try {
      expect((await request(http).get("/v1/platform/tenants").set(auth).expect(403)).body.code).toBe("mfa_setup_required");
    } finally { process.env.PLATFORM_REQUIRE_MFA = "false"; }
  });
});
