import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import { currentStep, hotp } from "../src/auth/totp.js";

let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
const PASS = "senha-muito-segura-123";
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

beforeAll(async () => {
  const { createApp } = await import("../dist/app.factory.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
});
afterAll(async () => app?.close());

async function signup() {
  const email = `mfa-${randomUUID()}@test.axion`;
  const r = await request(http).post("/v1/auth/signup").send({ tenantName: "MFA Org", name: "Admin", email, password: PASS }).expect(201);
  return { email, auth: bearer(r.body.token) };
}

/** Liga o MFA e devolve o segredo e os códigos de recuperação. O código usa o passo anterior para não colidir com o login seguinte. */
async function enable(auth: Record<string, string>) {
  await request(http).post("/v1/auth/mfa/setup").set(auth).send({ password: "errada-errada-1" }).expect(401);
  const s = await request(http).post("/v1/auth/mfa/setup").set(auth).send({ password: PASS }).expect(200);
  expect(s.body.otpauthUrl).toMatch(/^otpauth:\/\/totp\/AXION(:|%3A)/);
  await request(http).post("/v1/auth/mfa/enable").set(auth).send({ code: "000000" === hotp(s.body.secret, currentStep()) ? "111111" : "000000" }).expect(401);
  const e = await request(http).post("/v1/auth/mfa/enable").set(auth).send({ code: hotp(s.body.secret, currentStep() - 1) }).expect(200);
  expect(e.body.recoveryCodes).toHaveLength(10);
  return { secret: s.body.secret as string, recovery: e.body.recoveryCodes as string[] };
}

describe("MFA TOTP", () => {
  it("liga, exige código no login, recusa reuso e aceita código de recuperação uma vez", async () => {
    const A = await signup();
    const { secret, recovery } = await enable(A.auth);
    expect((await request(http).get("/v1/auth/me").set(A.auth).expect(200)).body.identity.mfaEnabled).toBe(true);
    await request(http).post("/v1/auth/mfa/setup").set(A.auth).send({ password: PASS }).expect(409);

    // login: senha certa devolve sessão pendente, que não abre nada além da verificação
    const l = await request(http).post("/v1/auth/login").send({ email: A.email, password: PASS }).expect(200);
    expect(l.body).toEqual({ status: "mfa_required", token: expect.any(String) });
    const pending = bearer(l.body.token);
    expect((await request(http).get("/v1/auth/me").set(pending).expect(401)).body.code).toBe("mfa_required");
    await request(http).get("/v1/tickets").set(pending).expect(401);
    await request(http).post("/v1/auth/mfa/verify").set(pending).send({ code: "123456" === hotp(secret, currentStep()) ? "654321" : "123456" }).expect(401);
    const code = hotp(secret, currentStep());
    const v = await request(http).post("/v1/auth/mfa/verify").set(pending).send({ code }).expect(200);
    expect(v.body).toMatchObject({ status: "ok", token: l.body.token });
    await request(http).get("/v1/tickets").set(pending).expect(200);
    await request(http).post("/v1/auth/mfa/verify").set(pending).send({ code }).expect(409);

    // mesmo código não serve de novo (replay)
    const l2 = await request(http).post("/v1/auth/login").send({ email: A.email, password: PASS }).expect(200);
    await request(http).post("/v1/auth/mfa/verify").set(bearer(l2.body.token)).send({ code }).expect(401);
    // código de recuperação: uso único, aceita com maiúsculas/espaços
    await request(http).post("/v1/auth/mfa/verify").set(bearer(l2.body.token)).send({ code: ` ${recovery[0]!.toUpperCase()} ` }).expect(200);
    const l3 = await request(http).post("/v1/auth/login").send({ email: A.email, password: PASS }).expect(200);
    await request(http).post("/v1/auth/mfa/verify").set(bearer(l3.body.token)).send({ code: recovery[0] }).expect(401);
    await request(http).post("/v1/auth/mfa/verify").set(bearer(l3.body.token)).send({ code: recovery[1] }).expect(200);

    // desligar pede senha + código
    await request(http).post("/v1/auth/mfa/disable").set(A.auth).send({ password: PASS, code: "999999" }).expect(401);
    await request(http).post("/v1/auth/mfa/disable").set(A.auth).send({ password: PASS, code: recovery[2] }).expect(204);
    const l4 = await request(http).post("/v1/auth/login").send({ email: A.email, password: PASS }).expect(200);
    expect(l4.body.status).toBe("ok");
  });

  it("aceitar convite com conta que tem MFA exige o código", async () => {
    const A = await signup();
    const { recovery } = await enable(A.auth);
    const B = await signup();
    const inv = await request(http).post("/v1/team/invitations").set(B.auth).send({ email: A.email, role: "technician" }).expect(201);
    const r = await request(http).post(`/v1/auth/invitations/${inv.body.token}/accept`).send({ password: PASS }).expect(401);
    expect(r.body.code).toBe("mfa_required");
    await request(http).post(`/v1/auth/invitations/${inv.body.token}/accept`).send({ password: PASS, code: recovery[0] }).expect(201);
  });

  it("o segredo fica cifrado no banco e a equipe vê quem tem MFA", async () => {
    const A = await signup();
    const { secret } = await enable(A.auth);
    const { createDb, identities } = await import("@axion/db");
    const { eq } = await import("drizzle-orm");
    const { db, close } = createDb(process.env.DATABASE_URL!, { max: 1 });
    const [row] = await db.select().from(identities).where(eq(identities.email, A.email));
    await close();
    expect(row!.mfaSecret).toMatch(/^v1\./);
    expect(row!.mfaSecret).not.toContain(secret);
    const members = await request(http).get("/v1/team/members").set(A.auth).expect(200);
    expect(members.body[0].mfa).toBe(true);
  });
});
