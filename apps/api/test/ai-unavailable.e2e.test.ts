import { randomUUID } from "node:crypto";
import postgres from "postgres";
import request from "supertest";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";

// Modelo próprio configurado, mas fora do ar: avisa, não grava nem consome, e a fila espera.
let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
const owner = postgres(process.env.DATABASE_URL!, { max: 1 });
const saved = { p: process.env.AI_PROVIDER, u: process.env.AI_LOCAL_URL };
let auth: { Authorization: string }, tenantId = "";

beforeAll(async () => {
  process.env.AI_PROVIDER = "local";
  process.env.AI_LOCAL_URL = "http://127.0.0.1:1";
  const { createApp } = await import("../dist/app.factory.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
  const r = await request(http).post("/v1/auth/signup").send({ tenantName: "Fora", name: "Admin", email: `down-${randomUUID()}@test.axion`, password: "senha-muito-segura-123" }).expect(201);
  auth = { Authorization: `Bearer ${r.body.token}` };
  tenantId = r.body.tenantId;
});
afterAll(async () => {
  await app?.close(); await owner.end();
  process.env.AI_PROVIDER = saved.p;
  if (saved.u === undefined) delete process.env.AI_LOCAL_URL; else process.env.AI_LOCAL_URL = saved.u;
});

it("avisa que está fora do ar sem gravar conversa nem execução", async () => {
  const s = await request(http).get("/v1/ai/status").set(auth).expect(200);
  expect(s.body).toMatchObject({ enabled: true, available: false, provider: "local" });
  const c = await request(http).post("/v1/ai/assistant/messages").set(auth).send({ message: "oi" }).expect(503);
  expect(c.body.code).toBe("ai_unavailable");
  const t = await request(http).post("/v1/tickets").set(auth).send({ subject: "Erro" }).expect(201);
  expect((await request(http).post(`/v1/tickets/${t.body.id}/ai/triage`).set(auth).expect(503)).body.code).toBe("ai_unavailable");
  const [n] = await owner`SELECT (SELECT count(*) FROM ai_conversations WHERE tenant_id = ${tenantId})::int AS conv, (SELECT count(*) FROM ai_runs WHERE tenant_id = ${tenantId})::int AS runs`;
  expect(n).toEqual({ conv: 0, runs: 0 });
});

it("a triagem automática espera na fila sem gastar tentativa", async () => {
  const { AiWorker } = await import("../dist/ai/ai.worker.js");
  expect(await app.get(AiWorker, { strict: false }).runOnce()).toBe(0);
  const jobs = await owner`SELECT status, attempts FROM ai_jobs WHERE tenant_id = ${tenantId}`;
  expect(jobs.length).toBeGreaterThan(0);
  for (const j of jobs) expect(j).toMatchObject({ status: "queued", attempts: 0 });
});
