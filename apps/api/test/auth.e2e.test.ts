import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";

let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;

beforeAll(async () => {
  const { createApp } = await import("../dist/app.factory.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
});
afterAll(async () => app?.close());

const email = () => `user-${randomUUID()}@test.axion`;
const password = "senha-muito-segura-123";

describe("auth", () => {
  it("health responde", async () => {
    await request(http).get("/v1/health").expect(200, { status: "ok" });
  });

  it("signup cria tenant, devolve sessão e /me mostra papel admin", async () => {
    const e = email();
    const res = await request(http).post("/v1/auth/signup")
      .send({ tenantName: "Blue Ocean Teste", name: "Ana", email: e, password, locale: "es" }).expect(201);
    expect(res.body.token).toBeTypeOf("string");
    const me = await request(http).get("/v1/auth/me").set("Authorization", `Bearer ${res.body.token}`).expect(200);
    expect(me.body.role).toBe("admin");
    expect(me.body.identity.locale).toBe("es");
    expect(me.body.tenant.id).toBe(res.body.tenantId);
  });

  it("login com senha certa devolve ok; errada devolve 401 genérico", async () => {
    const e = email();
    await request(http).post("/v1/auth/signup").send({ tenantName: "Tenant T", name: "Bia", email: e, password }).expect(201);
    const ok = await request(http).post("/v1/auth/login").send({ email: e, password }).expect(200);
    expect(ok.body.status).toBe("ok");
    const bad = await request(http).post("/v1/auth/login").send({ email: e, password: "errada-errada" }).expect(401);
    const ghost = await request(http).post("/v1/auth/login").send({ email: email(), password }).expect(401);
    expect(bad.body.code).toBe("invalid_credentials");
    expect(ghost.body.code).toBe("invalid_credentials");
  });

  it("e-mail duplicado devolve 409 e senha curta devolve 400", async () => {
    const e = email();
    await request(http).post("/v1/auth/signup").send({ tenantName: "Tenant T", name: "Caio", email: e, password }).expect(201);
    await request(http).post("/v1/auth/signup").send({ tenantName: "T2", name: "Caio", email: e, password }).expect(409);
    await request(http).post("/v1/auth/signup").send({ tenantName: "T3", name: "Caio", email: email(), password: "curta" }).expect(400);
  });

  it("selecionar tenant de outra pessoa é proibido", async () => {
    const a = await request(http).post("/v1/auth/signup").send({ tenantName: "Tenant A", name: "Dani", email: email(), password }).expect(201);
    const b = await request(http).post("/v1/auth/signup").send({ tenantName: "Tenant B", name: "Edu", email: email(), password }).expect(201);
    await request(http).post("/v1/auth/select-tenant").set("Authorization", `Bearer ${a.body.token}`)
      .send({ tenantId: b.body.tenantId }).expect(403);
  });

  it("/me não entra no limite estrito de login (a tela chama a cada carregamento)", async () => {
    const r = await request(http).post("/v1/auth/signup").send({ tenantName: "Throttle Teste", name: "Bia", email: email(), password }).expect(201);
    for (let i = 0; i < 15; i++) await request(http).get("/v1/auth/me").set("Authorization", `Bearer ${r.body.token}`).expect(200);
  });

  it("logout revoga a sessão e rota protegida exige token", async () => {
    const r = await request(http).post("/v1/auth/signup").send({ tenantName: "Tenant T", name: "Fê", email: email(), password }).expect(201);
    const auth = { Authorization: `Bearer ${r.body.token}` };
    await request(http).post("/v1/auth/logout").set(auth).expect(204);
    await request(http).get("/v1/auth/me").set(auth).expect(401);
    await request(http).get("/v1/auth/me").expect(401);
  });
});
