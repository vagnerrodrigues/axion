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
  const email = `po-${randomUUID()}@test.axion`;
  const r = await request(http).post("/v1/auth/signup").send({ tenantName, name: "Admin", email, password: PASS }).expect(201);
  return { email, auth: bearer(r.body.token), tenantId: r.body.tenantId as string };
}
async function operator() {
  const op = await signup("Operadora PO");
  await owner`INSERT INTO platform_admins (identity_id) SELECT id FROM identities WHERE email = ${op.email}`;
  return op;
}

describe("Central de administração: operação", () => {
  it("saúde do sistema só para operador", async () => {
    const op = await operator();
    const c = await signup("Cliente Saúde");
    await request(http).get("/v1/platform/health").set(c.auth).expect(403);
    const h = await request(http).get("/v1/platform/health").set(op.auth).expect(200);
    expect(h.body.db).toMatchObject({ migrations: expect.any(Number), lastMigration: expect.stringMatching(/^\d{4}_/) });
    expect(h.body.db.latencyMs).toBeGreaterThanOrEqual(0);
    expect(h.body.ai).toMatchObject({ enabled: true, provider: "mock" });
    expect(h.body.api.uptimeSeconds).toBeGreaterThanOrEqual(0);
  });

  it("avisos: operador publica e encerra; todos leem sem login", async () => {
    const op = await operator();
    const c = await signup("Cliente Aviso");
    const body = { kind: "warning", message: { "pt-BR": `Instabilidade ${randomUUID()}`, en: "Instability" } };
    await request(http).post("/v1/platform/announcements").set(c.auth).send(body).expect(403);
    await request(http).post("/v1/platform/announcements").set(op.auth).send({ kind: "info", message: { en: "only en" } }).expect(400);
    await request(http).post("/v1/platform/announcements").set(op.auth)
      .send({ ...body, startsAt: "2030-01-02T00:00:00Z", endsAt: "2030-01-01T00:00:00Z" }).expect(400);
    const a = await request(http).post("/v1/platform/announcements").set(op.auth).send(body).expect(201);
    const pub = await request(http).get("/v1/announcements").expect(200);
    expect(pub.body.map((x: { id: string }) => x.id)).toContain(a.body.id);
    expect(pub.body.find((x: { id: string }) => x.id === a.body.id)).not.toHaveProperty("createdBy");

    // manutenção futura aparece com até 72 h de antecedência; aviso comum futuro não
    const later = new Date(Date.now() + 24 * 3_600_000).toISOString();
    const m = await request(http).post("/v1/platform/announcements").set(op.auth)
      .send({ kind: "maintenance", message: { "pt-BR": "Janela de manutenção" }, startsAt: later }).expect(201);
    const i = await request(http).post("/v1/platform/announcements").set(op.auth)
      .send({ kind: "info", message: { "pt-BR": "Novidade amanhã" }, startsAt: later }).expect(201);
    const ids = (await request(http).get("/v1/announcements").expect(200)).body.map((x: { id: string }) => x.id);
    expect(ids).toContain(m.body.id);
    expect(ids).not.toContain(i.body.id);

    await request(http).post(`/v1/platform/announcements/${a.body.id}/end`).set(op.auth).expect(200);
    await request(http).post(`/v1/platform/announcements/${a.body.id}/end`).set(op.auth).expect(404);
    expect((await request(http).get("/v1/announcements")).body.map((x: { id: string }) => x.id)).not.toContain(a.body.id);
    for (const x of [m, i]) await request(http).post(`/v1/platform/announcements/${x.body.id}/end`).set(op.auth).expect(200);
  });

  it("auditoria global junta ações do operador em organizações e na plataforma", async () => {
    const op = await operator();
    const c = await signup("Cliente Audit Global");
    await request(http).get("/v1/platform/audit").set(c.auth).expect(403);
    await request(http).patch(`/v1/platform/tenants/${c.tenantId}`).set(op.auth).send({ plan: "starter" }).expect(200);
    const a = await request(http).post("/v1/platform/announcements").set(op.auth).send({ kind: "info", message: { "pt-BR": "Olá a todos" } }).expect(201);
    await request(http).post(`/v1/platform/announcements/${a.body.id}/end`).set(op.auth).expect(200);

    const g = await request(http).get("/v1/platform/audit?limit=200").set(op.auth).expect(200);
    const upd = g.body.find((x: { action: string; tenant: { id: string } | null }) => x.action === "platform.tenant_updated" && x.tenant?.id === c.tenantId);
    expect(upd).toMatchObject({ scope: "tenant", tenant: { name: "Cliente Audit Global" }, actorName: "Admin" });
    expect(g.body.find((x: { action: string; targetId: string }) => x.action === "platform.announcement_created" && x.targetId === a.body.id)).toMatchObject({ scope: "platform" });
    // sem "all", eventos comuns das organizações ficam de fora
    expect(g.body.every((x: { scope: string; metadata: { platform?: boolean } }) => x.scope === "platform" || x.metadata?.platform === true)).toBe(true);
    const all = await request(http).get("/v1/platform/audit?all=1&limit=500").set(op.auth).expect(200);
    expect(all.body.some((x: { metadata: { platform?: boolean } }) => !x.metadata?.platform)).toBe(true);
  });
});
