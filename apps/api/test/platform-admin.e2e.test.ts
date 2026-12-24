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
  const email = `pa-${randomUUID()}@test.axion`;
  const r = await request(http).post("/v1/auth/signup").send({ tenantName, name: "Admin", email, password: PASS }).expect(201);
  return { email, auth: bearer(r.body.token), tenantId: r.body.tenantId as string };
}
async function operator() {
  const op = await signup("Operadora PA");
  await owner`INSERT INTO platform_admins (identity_id) SELECT id FROM identities WHERE email = ${op.email}`;
  return op;
}

describe("Central de administração: organização", () => {
  it("detalhe, alteração auditada e acesso só de operador", async () => {
    const op = await operator();
    const c = await signup("Cliente Delta");
    await request(http).get(`/v1/platform/tenants/${c.tenantId}`).set(c.auth).expect(403);
    await request(http).patch(`/v1/platform/tenants/${c.tenantId}`).set(c.auth).send({ plan: "enterprise" }).expect(403);

    const d = await request(http).get(`/v1/platform/tenants/${c.tenantId}`).set(op.auth).expect(200);
    expect(d.body).toMatchObject({ name: "Cliente Delta", plan: "trial", status: "active", modules: { ai: true, flow: true, projects: false }, usage: { members: 1 } });
    expect(new Date(d.body.trialEndsAt).getTime()).toBeGreaterThan(Date.now() + 29 * 86_400_000);
    await request(http).get(`/v1/platform/tenants/${randomUUID()}`).set(op.auth).expect(404);

    await request(http).patch(`/v1/platform/tenants/${c.tenantId}`).set(op.auth).send({}).expect(400);
    await request(http).patch(`/v1/platform/tenants/${c.tenantId}`).set(op.auth).send({ plan: "gold" }).expect(400);
    await request(http).patch(`/v1/platform/tenants/${c.tenantId}`).set(op.auth).send({ modules: { xyz: true } }).expect(400);
    const u = await request(http).patch(`/v1/platform/tenants/${c.tenantId}`).set(op.auth)
      .send({ plan: "pro", trialEndsAt: null, maxUsers: 50, aiDailyRuns: 500, modules: { flow: false }, notes: "cliente piloto" }).expect(200);
    expect(u.body).toMatchObject({ plan: "pro", trialEndsAt: null, maxUsers: 50, modules: { flow: false, ai: true }, notes: "cliente piloto" });

    const list = await request(http).get("/v1/platform/tenants").set(op.auth).expect(200);
    expect(list.body.find((t: { id: string }) => t.id === c.tenantId)).toMatchObject({ plan: "pro", maxUsers: 50 });
    const me = await request(http).get("/v1/auth/me").set(c.auth).expect(200);
    expect(me.body.tenant).toMatchObject({ plan: "pro", modules: { flow: false } });

    const audit = await request(http).get(`/v1/platform/tenants/${c.tenantId}/audit?limit=20`).set(op.auth).expect(200);
    const ev = audit.body.find((a: { action: string }) => a.action === "platform.tenant_updated");
    expect(ev.metadata).toMatchObject({ platform: true, to: { plan: "pro" }, from: { plan: "trial" }, notesChanged: true });
    expect(JSON.stringify(ev.metadata)).not.toContain("cliente piloto");

    const mem = await request(http).get(`/v1/platform/tenants/${c.tenantId}/members`).set(op.auth).expect(200);
    expect(mem.body).toEqual([expect.objectContaining({ email: c.email, role: "admin", active: true, mfa: false })]);
  });
});

describe("Central de administração: limites e módulos", () => {
  it("limite de usuários barra convite e aceite", async () => {
    const op = await operator();
    const c = await signup("Cliente Limite");
    await request(http).patch(`/v1/platform/tenants/${c.tenantId}`).set(op.auth).send({ maxUsers: 2 }).expect(200);
    const i1 = await request(http).post("/v1/team/invitations").set(c.auth).send({ email: `u1-${randomUUID()}@test.axion`, role: "technician" }).expect(201);
    const over = await request(http).post("/v1/team/invitations").set(c.auth).send({ email: `u2-${randomUUID()}@test.axion`, role: "technician" }).expect(409);
    expect(over.body).toMatchObject({ code: "user_limit", limit: 2 });

    // o operador gera um convite mesmo acima do limite; o aceite respeita o limite
    const opInv = await request(http).post(`/v1/platform/tenants/${c.tenantId}/invitations`).set(op.auth).send({ email: `adm-${randomUUID()}@test.axion` }).expect(201);
    expect(opInv.body).toMatchObject({ role: "admin" });
    await request(http).post(`/v1/auth/invitations/${i1.body.token}/accept`).send({ name: "Um", password: PASS }).expect(201);
    expect((await request(http).post(`/v1/auth/invitations/${opInv.body.token}/accept`).send({ name: "Dois", password: PASS }).expect(409)).body.code).toBe("user_limit");

    await request(http).patch(`/v1/platform/tenants/${c.tenantId}`).set(op.auth).send({ maxUsers: null }).expect(200);
    await request(http).post(`/v1/auth/invitations/${opInv.body.token}/accept`).send({ name: "Dois", password: PASS }).expect(201);
  });

  it("convite regerado pelo operador revoga o anterior", async () => {
    const op = await operator();
    const c = await signup("Cliente Convite");
    const email = `re-${randomUUID()}@test.axion`;
    const a = await request(http).post(`/v1/platform/tenants/${c.tenantId}/invitations`).set(op.auth).send({ email }).expect(201);
    const b = await request(http).post(`/v1/platform/tenants/${c.tenantId}/invitations`).set(op.auth).send({ email }).expect(201);
    await request(http).get(`/v1/auth/invitations/${a.body.token}`).expect(410);
    await request(http).get(`/v1/auth/invitations/${b.body.token}`).expect(200);
    const open = await request(http).get(`/v1/platform/tenants/${c.tenantId}/invitations`).set(op.auth).expect(200);
    expect(open.body.filter((i: { email: string }) => i.email === email)).toHaveLength(1);
    await request(http).post(`/v1/platform/tenants/${randomUUID()}/invitations`).set(op.auth).send({ email }).expect(404);
  });

  it("módulo de IA desligado e cota diária por organização", async () => {
    const op = await operator();
    const c = await signup("Cliente IA");
    const t = await request(http).post("/v1/tickets").set(c.auth).send({ subject: "Erro no faturamento", priority: "low" }).expect(201);
    await request(http).patch(`/v1/platform/tenants/${c.tenantId}`).set(op.auth).send({ modules: { ai: false } }).expect(200);
    expect((await request(http).get("/v1/ai/status").set(c.auth).expect(200)).body).toMatchObject({ enabled: false, moduleEnabled: false });
    expect((await request(http).post(`/v1/tickets/${t.body.id}/ai/triage`).set(c.auth).expect(403)).body.code).toBe("module_disabled");

    await request(http).patch(`/v1/platform/tenants/${c.tenantId}`).set(op.auth).send({ modules: { ai: true }, aiDailyRuns: 1 }).expect(200);
    await request(http).post(`/v1/tickets/${t.body.id}/ai/triage`).set(c.auth).expect(201);
    await request(http).post(`/v1/tickets/${t.body.id}/ai/triage`).set(c.auth).expect(429);
  });

  it("trial vencido bloqueia acesso e login; operador estende", async () => {
    const op = await operator();
    const c = await signup("Cliente Trial");
    await request(http).patch(`/v1/platform/tenants/${c.tenantId}`).set(op.auth).send({ trialEndsAt: new Date(Date.now() - 60_000).toISOString() }).expect(200);
    expect((await request(http).get("/v1/tickets").set(c.auth).expect(403)).body.code).toBe("trial_expired");
    expect((await request(http).post("/v1/auth/login").send({ email: c.email, password: PASS }).expect(403)).body.code).toBe("trial_expired");
    await request(http).patch(`/v1/platform/tenants/${c.tenantId}`).set(op.auth).send({ trialEndsAt: new Date(Date.now() + 7 * 86_400_000).toISOString() }).expect(200);
    await request(http).post("/v1/auth/login").send({ email: c.email, password: PASS }).expect(200);
  });
});

describe("Central de administração: suporte", () => {
  it("reset de MFA e link de redefinição de senha (uso único)", async () => {
    const op = await operator();
    const c = await signup("Cliente Suporte");
    const [{ id }] = (await owner`SELECT id FROM identities WHERE email = ${c.email}`) as unknown as [{ id: string }];
    await owner`UPDATE identities SET mfa_secret = 'x', mfa_enabled_at = now() WHERE id = ${id}`;
    const outro = await signup("Outra Org");
    await request(http).post(`/v1/platform/tenants/${outro.tenantId}/members/${id}/reset-mfa`).set(op.auth).expect(404);
    await request(http).post(`/v1/platform/tenants/${c.tenantId}/members/${id}/reset-mfa`).set(c.auth).expect(403);
    await request(http).post(`/v1/platform/tenants/${c.tenantId}/members/${id}/reset-mfa`).set(op.auth).expect(200);
    const [after] = await owner`SELECT mfa_enabled_at, mfa_secret FROM identities WHERE id = ${id}`;
    expect(after).toMatchObject({ mfa_enabled_at: null, mfa_secret: null });
    await request(http).get("/v1/tickets").set(c.auth).expect(401); // sessões derrubadas

    const r = await request(http).post(`/v1/platform/tenants/${c.tenantId}/members/${id}/password-reset`).set(op.auth).expect(200);
    expect(r.body.token).toBeTruthy();
    const [stored] = await owner`SELECT token_hash FROM password_resets WHERE identity_id = ${id} AND used_at IS NULL`;
    expect(stored!.token_hash).not.toBe(r.body.token);
    expect((await request(http).get(`/v1/auth/password-reset/${r.body.token}`).expect(200)).body.email).toBe(c.email);
    await request(http).post(`/v1/auth/password-reset/${r.body.token}`).send({ newPassword: "curta" }).expect(400);
    await request(http).post(`/v1/auth/password-reset/${r.body.token}`).send({ newPassword: "nova-senha-segura-456" }).expect(204);
    await request(http).post(`/v1/auth/password-reset/${r.body.token}`).send({ newPassword: "outra-senha-segura-789" }).expect(410);
    await request(http).get(`/v1/auth/password-reset/${r.body.token}`).expect(410);
    await request(http).post("/v1/auth/login").send({ email: c.email, password: PASS }).expect(401);
    await request(http).post("/v1/auth/login").send({ email: c.email, password: "nova-senha-segura-456" }).expect(200);

    const audit = await request(http).get(`/v1/platform/tenants/${c.tenantId}/audit`).set(op.auth).expect(200);
    const actions = audit.body.map((a: { action: string }) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["platform.mfa_reset", "platform.password_reset_link"]));
  });
});
