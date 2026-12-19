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
  const email = `pg-${randomUUID()}@test.axion`;
  const r = await request(http).post("/v1/auth/signup").send({ tenantName, name: `Admin ${tenantName}`, email, password: PASS }).expect(201);
  return { email, token: r.body.token as string, auth: bearer(r.body.token), tenantId: r.body.tenantId as string };
}
async function operator(role = "owner") {
  const op = await signup(`Operadora ${role}`);
  await owner`INSERT INTO platform_admins (identity_id, role) SELECT id, ${role} FROM identities WHERE email = ${op.email}`;
  return op;
}

describe("Papéis de operador", () => {
  it("viewer só lê; support faz suporte; só owner gerencia operadores", async () => {
    const own = await operator("owner");
    const viewer = await operator("viewer");
    const support = await operator("support");
    const c = await signup("Cliente Papéis");
    await request(http).get(`/v1/platform/tenants/${c.tenantId}`).set(viewer.auth).expect(200);
    expect((await request(http).patch(`/v1/platform/tenants/${c.tenantId}`).set(viewer.auth).send({ plan: "pro" }).expect(403)).body.code).toBe("platform_role");
    await request(http).post(`/v1/platform/tenants/${c.tenantId}/invitations`).set(viewer.auth).send({ email: `x-${randomUUID()}@test.axion` }).expect(403);
    await request(http).post(`/v1/platform/tenants/${c.tenantId}/invitations`).set(support.auth).send({ email: `x-${randomUUID()}@test.axion` }).expect(201);
    await request(http).patch(`/v1/platform/tenants/${c.tenantId}`).set(support.auth).send({ plan: "pro" }).expect(403);
    expect((await request(http).get("/v1/auth/me").set(support.auth)).body.platformRole).toBe("support");

    // gestão de operadores
    const novo = await signup("Futuro Operador");
    await request(http).post("/v1/platform/operators").set(support.auth).send({ email: novo.email, role: "viewer" }).expect(403);
    await request(http).post("/v1/platform/operators").set(own.auth).send({ email: `ninguem-${randomUUID()}@test.axion`, role: "viewer" }).expect(404);
    const list = await request(http).post("/v1/platform/operators").set(own.auth).send({ email: novo.email, role: "viewer" }).expect(201);
    const added = list.body.find((o: { email: string }) => o.email === novo.email);
    expect(added).toMatchObject({ role: "viewer", source: "console" });
    await request(http).post("/v1/platform/operators").set(own.auth).send({ email: novo.email, role: "viewer" }).expect(409);
    await request(http).get("/v1/platform/tenants").set(novo.auth).expect(200);
    await request(http).patch(`/v1/platform/operators/${added.identityId}`).set(own.auth).send({ role: "support" }).expect(200);
    const ownId = (await request(http).get("/v1/auth/me").set(own.auth)).body.identity.id;
    expect((await request(http).delete(`/v1/platform/operators/${ownId}`).set(own.auth).expect(409)).body.code).toBe("locked");
    await request(http).delete(`/v1/platform/operators/${added.identityId}`).set(own.auth).expect(200);
    await request(http).get("/v1/platform/tenants").set(novo.auth).expect(403);
  });
});

describe("Acesso de suporte com consentimento", () => {
  it("sem autorização não entra; com autorização entra só leitura e a organização vê e revoga", async () => {
    const op = await operator("support");
    const c = await signup("Cliente Consentimento");
    await request(http).post("/v1/tickets").set(c.auth).send({ subject: "Chamado do cliente", priority: "low" }).expect(201);
    expect((await request(http).post(`/v1/platform/tenants/${c.tenantId}/support-session`).set(op.auth).expect(403)).body.code).toBe("no_support_grant");

    await request(http).post("/v1/support-access").set(c.auth).send({ hours: 5 }).expect(400);
    const g = await request(http).post("/v1/support-access").set(c.auth).send({ hours: 24, reason: "Erro no SLA" }).expect(201);
    const d = await request(http).get(`/v1/platform/tenants/${c.tenantId}`).set(op.auth).expect(200);
    expect(d.body.support).toMatchObject({ id: g.body.id, reason: "Erro no SLA" });

    const s = await request(http).post(`/v1/platform/tenants/${c.tenantId}/support-session`).set(op.auth).expect(200);
    expect(String(s.headers["set-cookie"])).toContain("axion_support=");
    const sup = bearer(s.body.token);
    const me = await request(http).get("/v1/auth/me").set(sup).expect(200);
    expect(me.body).toMatchObject({ role: "manager", tenant: { id: c.tenantId }, support: { expiresAt: expect.any(String) } });
    expect((await request(http).get("/v1/tickets").set(sup).expect(200)).body.items ?? []).toBeDefined();
    expect((await request(http).post("/v1/tickets").set(sup).send({ subject: "x", priority: "low" }).expect(403)).body.code).toBe("support_read_only");
    await request(http).get("/v1/support-access").set(sup).expect(403); // exige admin
    await request(http).get("/v1/tenant/export").set(sup).expect(403);

    const mine = await request(http).get("/v1/support-access").set(c.auth).expect(200);
    expect(mine.body[0]).toMatchObject({ id: g.body.id, active: true, sessions: [expect.objectContaining({ actorName: "Admin Operadora support" })] });

    await request(http).post(`/v1/support-access/${g.body.id}/revoke`).set(c.auth).expect(200);
    expect((await request(http).get("/v1/tickets").set(sup).expect(401)).body.code).toBe("support_access_ended");
    await request(http).post(`/v1/platform/tenants/${c.tenantId}/support-session`).set(op.auth).expect(403);
  });

  it("cookie de suporte tem prioridade e, ao sair, volta a sessão do operador", async () => {
    const op = await operator("owner");
    const c = await signup("Cliente Cookie Suporte");
    await request(http).post("/v1/support-access").set(c.auth).send({ hours: 1 }).expect(201);
    const s = await request(http).post(`/v1/platform/tenants/${c.tenantId}/support-session`).set(op.auth).expect(200);
    const cookie = `axion_session=${op.token}; axion_support=${s.body.token}`;
    expect((await request(http).get("/v1/auth/me").set("Cookie", cookie)).body.support).toBeTruthy();
    await request(http).post("/v1/auth/logout").set("Cookie", cookie).set("x-axion-csrf", "1").expect(204);
    const back = await request(http).get("/v1/auth/me").set("Cookie", cookie).expect(200);
    expect(back.body.support).toBeUndefined();
    expect(back.body.platformAdmin).toBe(true);
  });
});

describe("LGPD", () => {
  it("admin exporta os dados da organização sem segredos", async () => {
    const c = await signup("Cliente Export");
    await request(http).post("/v1/tickets").set(c.auth).send({ subject: "Exportar", priority: "low" }).expect(201);
    await request(http).post("/v1/team/invitations").set(c.auth).send({ email: `i-${randomUUID()}@test.axion`, role: "technician" }).expect(201);
    const e = await request(http).get("/v1/tenant/export").set(c.auth).expect(200);
    expect(e.body).toMatchObject({ format: "axion.export.v1", tenant: { id: c.tenantId }, tickets: [expect.objectContaining({ subject: "Exportar" })] });
    const txt = JSON.stringify(e.body);
    for (const secret of ["password_hash", "passwordHash", "tokenHash", "token_hash", "mfaSecret", "mfa_secret"]) expect(txt).not.toContain(secret);
  });

  it("exclusão: exige suspensão, carência de 7 dias, nome confirmado e owner", async () => {
    const own = await operator("owner");
    const adm = await operator("admin");
    const c = await signup("Cliente Excluir");
    expect((await request(http).post(`/v1/platform/tenants/${c.tenantId}/deletion`).set(own.auth).send({ schedule: true }).expect(409)).body.code).toBe("not_suspended");
    await request(http).post(`/v1/platform/tenants/${c.tenantId}/suspend`).set(own.auth).expect(200);
    const sch = await request(http).post(`/v1/platform/tenants/${c.tenantId}/deletion`).set(adm.auth).send({ schedule: true }).expect(200);
    expect(sch.body.deletionRequestedAt).toBeTruthy();
    await request(http).post(`/v1/platform/tenants/${c.tenantId}/purge`).set(adm.auth).send({ confirmName: "Cliente Excluir" }).expect(403);
    expect((await request(http).post(`/v1/platform/tenants/${c.tenantId}/purge`).set(own.auth).send({ confirmName: "Cliente Excluir" }).expect(409)).body.code).toBe("grace_period");
    await owner`UPDATE tenants SET deletion_requested_at = now() - interval '8 days' WHERE id = ${c.tenantId}`;
    expect((await request(http).post(`/v1/platform/tenants/${c.tenantId}/purge`).set(own.auth).send({ confirmName: "outro" }).expect(409)).body.code).toBe("name_mismatch");
    await request(http).post(`/v1/platform/tenants/${c.tenantId}/purge`).set(own.auth).send({ confirmName: "Cliente Excluir" }).expect(200);
    await request(http).get(`/v1/platform/tenants/${c.tenantId}`).set(own.auth).expect(404);
    expect((await owner`SELECT count(*)::int AS n FROM audit_events WHERE tenant_id = ${c.tenantId}`)[0]!.n).toBe(0);
    const g = await request(http).get("/v1/platform/audit?limit=100").set(own.auth).expect(200);
    expect(g.body.find((x: { action: string; targetId: string }) => x.action === "platform.tenant_purged" && x.targetId === c.tenantId)).toBeTruthy();
    // cancelar exclusão volta ao normal
    const c2 = await signup("Cliente Cancela");
    await request(http).post(`/v1/platform/tenants/${c2.tenantId}/suspend`).set(own.auth).expect(200);
    await request(http).post(`/v1/platform/tenants/${c2.tenantId}/deletion`).set(own.auth).send({ schedule: true }).expect(200);
    expect((await request(http).post(`/v1/platform/tenants/${c2.tenantId}/deletion`).set(own.auth).send({ schedule: false }).expect(200)).body.deletionRequestedAt).toBeNull();
  });
});
