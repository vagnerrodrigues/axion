import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";

let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
const PASS = "senha-muito-segura-123";

beforeAll(async () => {
  const { createApp } = await import("../dist/app.factory.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
});
afterAll(async () => app?.close());

const cookieOf = (r: request.Response) => {
  const raw = ([] as string[]).concat(r.headers["set-cookie"] ?? []).find((c) => c.startsWith("axion_session="));
  return raw;
};

describe("Sessão em cookie httpOnly", () => {
  it("login grava cookie httpOnly; leitura funciona; escrita exige o cabeçalho anti-CSRF; logout apaga", async () => {
    const email = `ck-${randomUUID()}@test.axion`;
    await request(http).post("/v1/auth/signup").send({ tenantName: "Cookie Org", name: "Admin", email, password: PASS }).expect(201);
    const l = await request(http).post("/v1/auth/login").send({ email, password: PASS }).expect(200);
    const raw = cookieOf(l)!;
    expect(raw).toMatch(/HttpOnly/i);
    expect(raw).toMatch(/SameSite=Lax/i);
    const cookie = raw.split(";")[0]!;

    await request(http).get("/v1/auth/me").set("Cookie", cookie).expect(200);
    const forged = await request(http).post("/v1/clients").set("Cookie", cookie).send({ name: "Forjado" }).expect(403);
    expect(forged.body.code).toBe("csrf");
    await request(http).post("/v1/clients").set("Cookie", cookie).set("x-axion-csrf", "1").send({ name: "Legítimo" }).expect(201);
    // Bearer (integrações) não precisa do cabeçalho
    await request(http).post("/v1/clients").set("Authorization", `Bearer ${l.body.token}`).send({ name: "Via token" }).expect(201);

    const out = await request(http).post("/v1/auth/logout").set("Cookie", cookie).set("x-axion-csrf", "1").expect(204);
    expect(cookieOf(out)).toMatch(/axion_session=;/);
    await request(http).get("/v1/auth/me").set("Cookie", cookie).expect(401);
  });

  it("CORS libera o cabeçalho anti-CSRF só para a origem da web", async () => {
    const r = await request(http).options("/v1/clients").set("Origin", "http://localhost:3000")
      .set("Access-Control-Request-Method", "POST").set("Access-Control-Request-Headers", "x-axion-csrf,content-type");
    expect(r.headers["access-control-allow-origin"]).toBe("http://localhost:3000");
    expect(String(r.headers["access-control-allow-headers"])).toContain("x-axion-csrf");
    const evil = await request(http).options("/v1/clients").set("Origin", "https://evil.example").set("Access-Control-Request-Method", "POST");
    expect(evil.headers["access-control-allow-origin"]).not.toBe("https://evil.example");
  });
});
