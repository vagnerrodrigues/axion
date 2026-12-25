import { randomUUID } from "node:crypto";
import postgres from "postgres";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { INestApplication } from "@nestjs/common";

let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
let worker: { runOnce(): Promise<number> };
let gateway: { triage: (...a: unknown[]) => Promise<unknown> };
const owner = postgres(process.env.DATABASE_URL!, { max: 1 });

async function signup(tenantName: string) {
  const r = await request(http).post("/v1/auth/signup")
    .send({ tenantName, name: "Admin", email: `at-${randomUUID()}@test.axion`, password: "senha-muito-segura-123" }).expect(201);
  return { tenantId: r.body.tenantId as string, auth: { Authorization: `Bearer ${r.body.token}` } };
}
type Org = Awaited<ReturnType<typeof signup>>;
const category = async (o: Org, name: string, extra = {}) =>
  (await request(http).post("/v1/categories").set(o.auth).send({ name, ...extra }).expect(201)).body.id as string;
const open = async (o: Org, body: Record<string, unknown>) => (await request(http).post("/v1/tickets").set(o.auth).send(body).expect(201)).body as { id: string };
const get = async (o: Org, id: string) => (await request(http).get(`/v1/tickets/${id}`).set(o.auth).expect(200)).body;
const ai = async (o: Org, id: string) => (await request(http).get(`/v1/tickets/${id}/ai`).set(o.auth).expect(200)).body;
const job = async (id: string) => (await owner`SELECT status, reason, attempts FROM ai_jobs WHERE ticket_id = ${id}`)[0];
async function drain() { while (await worker.runOnce()); }
const notes = async (id: string) => (await owner`SELECT body FROM ticket_messages WHERE ticket_id = ${id} AND visibility = 'internal' AND author_type = 'agent' ORDER BY created_at`).map((r) => r.body as string);

/** Resposta do modelo com a confiança que o teste quer. */
const answer = (o: Record<string, unknown>) => vi.spyOn(gateway, "triage").mockResolvedValueOnce({
  provider: "mock", model: "m", promptVersion: "t", status: "succeeded", error: null, inputTokens: 0, outputTokens: 0, latencyMs: 1,
  output: { summary: "s", priority: "medium", type: "incident", category: null, categoryConfidence: 0, language: "pt-BR", suggestedReply: "r", confidence: 0.9, rationale: "x", ...o },
});

beforeAll(async () => {
  const { createApp } = await import("../dist/app.factory.js");
  const { AiWorker } = await import("../dist/ai/ai.worker.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
  worker = app.get(AiWorker, { strict: false });
  // A instância que a triagem usa (o módulo da plataforma tem a dele).
  gateway = (worker as unknown as { gateway: typeof gateway }).gateway;
});
beforeEach(async () => { vi.restoreAllMocks(); await owner`DELETE FROM ai_jobs`; });
afterAll(async () => { await app?.close(); await owner.end(); });

describe("triagem automática na abertura", () => {
  it("grava a categoria sozinha com confiança alta; prioridade e tipo esperam aprovação", async () => {
    const A = await signup("Auto A");
    const fiscal = await category(A, "Fiscal");
    const t = await open(A, { subject: "Fiscal parado", description: "ninguém emite nota", priority: "low" });
    expect((await ai(A, t.id)).job.status).toBe("queued");
    await drain();

    const d = await get(A, t.id);
    expect(d).toMatchObject({ categoryId: fiscal, priority: "low" });
    const view = await ai(A, t.id);
    expect(view).toMatchObject({ autoCategory: true, job: { status: "done" } });
    expect(view.runs[0].requestedBy).toBeNull();
    const ap = view.approvals.find((a: { status: string }) => a.status === "pending");
    expect(ap.payload).toMatchObject({ priority: "critical", categoryId: null });

    const hist = (await request(http).get(`/v1/tickets/${t.id}/history`).set(A.auth).expect(200)).body as { action: string; actorType: string; metadata: Record<string, unknown> }[];
    expect(hist.find((h) => h.action === "ticket.updated")).toMatchObject({ actorType: "agent", metadata: { via: "ai_auto" } });

    // Na fila, a sugestão vem junto do chamado, e o filtro traz só os pendentes.
    const list = (await request(http).get("/v1/tickets?ai=pending").set(A.auth).expect(200)).body.items;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ categoryName: "Fiscal", suggestion: { approvalId: ap.id, priority: "critical", category: null } });
    await request(http).post(`/v1/ai/approvals/${ap.id}/approve`).set(A.auth).send({}).expect(200);
    expect(await get(A, t.id)).toMatchObject({ priority: "critical", categoryId: fiscal });
    expect((await ai(A, t.id)).autoCategory).toBe(true);
    expect((await request(http).get("/v1/tickets?ai=pending").set(A.auth).expect(200)).body.items).toHaveLength(0);
  });

  it("confiança abaixo de 85% só sugere a categoria", async () => {
    const A = await signup("Auto B");
    const id = await category(A, "Rede");
    const t = await open(A, { subject: "Algo estranho" });
    answer({ category: "Rede", categoryConfidence: 0.84 });
    await drain();
    expect((await get(A, t.id)).categoryId).toBeNull();
    const ap = (await ai(A, t.id)).approvals[0];
    expect(ap).toMatchObject({ status: "pending", payload: { categoryId: id } });
    await request(http).post(`/v1/ai/approvals/${ap.id}/approve`).set(A.auth).send({}).expect(200);
    expect((await get(A, t.id)).categoryId).toBe(id);
  });

  it("modo suggest não grava nada; modo off nem entra na fila", async () => {
    const A = await signup("Auto C");
    await category(A, "Fiscal");
    await request(http).patch("/v1/tenant").set(A.auth).send({ aiTriageMode: "suggest" }).expect(200);
    const t = await open(A, { subject: "Fiscal parado" });
    await drain();
    expect((await get(A, t.id)).categoryId).toBeNull();
    expect((await ai(A, t.id)).approvals[0].status).toBe("pending");
    await request(http).patch("/v1/tenant").set(A.auth).send({ aiTriageMode: "off" }).expect(200);
    expect(await job((await open(A, { subject: "Fiscal parado" })).id)).toBeUndefined();
    await request(http).patch("/v1/tenant").set(A.auth).send({ aiTriageMode: "tudo" }).expect(400);
  });

  it("chamado que já nasce com categoria não entra na fila, e a escolha de uma pessoa não é sobrescrita", async () => {
    const A = await signup("Auto D");
    const fiscal = await category(A, "Fiscal");
    const rede = await category(A, "Rede");
    expect(await job((await open(A, { subject: "Fiscal", categoryId: rede })).id)).toBeUndefined();

    const t = await open(A, { subject: "Fiscal parado" });
    await request(http).post(`/v1/tickets/${t.id}/assume`).set(A.auth).expect(200);
    const v = (await get(A, t.id)).version;
    await request(http).patch(`/v1/tickets/${t.id}`).set(A.auth).send({ version: v, categoryId: rede }).expect(200);
    await drain();
    expect((await get(A, t.id)).categoryId).toBe(rede);
    void fiscal;
  });

  it("aprovar não desfaz o que alguém mudou depois da análise", async () => {
    const A = await signup("Auto E");
    const t = await open(A, { subject: "x", priority: "low" });
    answer({ priority: "critical", type: "question" });
    await drain();
    await request(http).post(`/v1/tickets/${t.id}/assume`).set(A.auth).expect(200);
    const v = (await get(A, t.id)).version;
    await request(http).patch(`/v1/tickets/${t.id}`).set(A.auth).send({ version: v, priority: "high" }).expect(200);
    const ap = (await ai(A, t.id)).approvals[0];
    await request(http).post(`/v1/ai/approvals/${ap.id}/approve`).set(A.auth).send({}).expect(200);
    expect(await get(A, t.id)).toMatchObject({ priority: "high", type: "question" });
  });

  it("aprovar depois que alguém já deixou o chamado igual à sugestão só registra a decisão", async () => {
    const A = await signup("Auto E2");
    const t = await open(A, { subject: "x", priority: "low" });
    answer({ priority: "critical" });
    await drain();
    await request(http).post(`/v1/tickets/${t.id}/assume`).set(A.auth).expect(200);
    const v = (await get(A, t.id)).version;
    const { version } = (await request(http).patch(`/v1/tickets/${t.id}`).set(A.auth).send({ version: v, priority: "critical" }).expect(200)).body;
    const ap = (await ai(A, t.id)).approvals[0];
    const r = await request(http).post(`/v1/ai/approvals/${ap.id}/approve`).set(A.auth).send({}).expect(200);
    expect(r.body.approval.status).toBe("approved");
    expect(await get(A, t.id)).toMatchObject({ priority: "critical", type: "incident" });
    expect(version).toBeGreaterThan(v);
  });

  it("sem nada a mudar, não cria aprovação; categoria inativa não é oferecida", async () => {
    const A = await signup("Auto F");
    await category(A, "Antiga", { active: false });
    const t = await open(A, { subject: "Antiga" });
    const spy = answer({});
    await drain();
    expect((spy.mock.calls[0]![0] as { categories: string[] }).categories).toEqual([]);
    expect((await ai(A, t.id)).approvals).toEqual([]);
  });

  it("falha do modelo tenta de novo mais tarde e desiste na 3ª; limite diário não insiste", async () => {
    const A = await signup("Auto G");
    const t = await open(A, { subject: "x" });
    const fail = { provider: "mock", model: "m", promptVersion: "t", status: "failed", output: null, error: "api_529", inputTokens: 0, outputTokens: 0, latencyMs: 1 };
    vi.spyOn(gateway, "triage").mockResolvedValue(fail);
    await drain();
    expect(await job(t.id)).toMatchObject({ status: "queued", reason: "api_529", attempts: 1 });
    for (let i = 0; i < 2; i++) { await owner`UPDATE ai_jobs SET run_after = now()`; await drain(); }
    expect(await job(t.id)).toMatchObject({ status: "failed", attempts: 3 });

    await owner`UPDATE tenants SET ai_daily_runs = 1 WHERE id = ${A.tenantId}`;
    const q = await open(A, { subject: "y" });
    await drain();
    expect(await job(q.id)).toMatchObject({ status: "skipped", reason: "ai_quota" });
  });

  it("não mistura organizações: categoria de uma não aparece na outra", async () => {
    const A = await signup("Auto H");
    const B = await signup("Auto I");
    await category(A, "Fiscal");
    const t = await open(B, { subject: "Fiscal parado" });
    await drain();
    expect((await get(B, t.id)).categoryId).toBeNull();
    expect((await request(http).get("/v1/tickets?ai=pending").set(A.auth).expect(200)).body.items).toEqual([]);
  });

  it("oferece a árvore por caminho inteiro e grava o nível mais fundo sem nota", async () => {
    const A = await signup("Nota A");
    const sap = await category(A, "SAP");
    const addons = await category(A, "Addons", { parentId: sap });
    const t = await open(A, { subject: "Addon travado" });
    const spy = answer({ category: "SAP > Addons", categoryConfidence: 0.95 });
    await drain();
    expect((spy.mock.calls[0]![0] as { categories: string[] }).categories.sort()).toEqual(["SAP", "SAP > Addons"]);
    expect((await get(A, t.id)).categoryId).toBe(addons);
    expect(await notes(t.id)).toEqual([]);
  });

  it("confiança baixa, nada que sirva ou nome inventado: nota interna pede ao N1 para conferir", async () => {
    const A = await signup("Nota B");
    await category(A, "Rede");
    const low = await open(A, { subject: "Algo estranho" });
    answer({ category: "Rede", categoryConfidence: 0.6 });
    await drain();
    expect((await get(A, low.id)).categoryId).toBeNull();
    expect((await notes(low.id))[0]).toMatch(/Verificar a classificação[\s\S]*Rede \(confiança 60%\)[\s\S]*N1/);
    const invented = await open(A, { subject: "Outra coisa" });
    answer({ category: "Impressora", categoryConfidence: 0.99, language: "en" });
    await drain();
    expect((await get(A, invented.id)).categoryId).toBeNull();
    expect((await notes(invented.id))[0]).toContain("no registered category");
    const hist = (await request(http).get(`/v1/tickets/${invented.id}/history`).set(A.auth).expect(200)).body as { action: string; actorType: string; metadata: Record<string, unknown> }[];
    expect(hist.find((h) => h.action === "ticket.message_added")).toMatchObject({ actorType: "agent", metadata: { via: "ai_classification", doubt: "none" } });
  });

  it("parou num nível com itens abaixo: grava e pede para conferir o resto", async () => {
    const A = await signup("Nota C");
    const sap = await category(A, "SAP");
    await category(A, "Addons", { parentId: sap });
    const t = await open(A, { subject: "SAP lento" });
    answer({ category: "SAP", categoryConfidence: 0.9 });
    await drain();
    expect((await get(A, t.id)).categoryId).toBe(sap);
    expect((await notes(t.id))[0]).toContain("há níveis abaixo");
  });

  it("sem categorias cadastradas ou já classificado por alguém, não há nota", async () => {
    const A = await signup("Nota D");
    const empty = await open(A, { subject: "x" });
    await drain();
    expect(await notes(empty.id)).toEqual([]);
    const rede = await category(A, "Rede");
    const t = await open(A, { subject: "y" });
    await request(http).post(`/v1/tickets/${t.id}/assume`).set(A.auth).expect(200);
    await request(http).patch(`/v1/tickets/${t.id}`).set(A.auth).send({ version: (await get(A, t.id)).version, categoryId: rede }).expect(200);
    await drain();
    expect(await notes(t.id)).toEqual([]);
  });

  it("limite diário, recusa ou falhas seguidas deixam a nota uma vez só", async () => {
    const A = await signup("Nota E");
    await category(A, "Rede");
    const fail = { provider: "mock", model: "m", promptVersion: "t", status: "failed", output: null, error: "api_529", inputTokens: 0, outputTokens: 0, latencyMs: 1 };
    const t = await open(A, { subject: "x" });
    vi.spyOn(gateway, "triage").mockResolvedValue(fail);
    await drain();
    expect(await notes(t.id)).toEqual([]);
    for (let i = 0; i < 2; i++) { await owner`UPDATE ai_jobs SET run_after = now()`; await drain(); }
    expect(await notes(t.id)).toHaveLength(1);

    vi.restoreAllMocks();
    const refused = await open(A, { subject: "z" });
    vi.spyOn(gateway, "triage").mockResolvedValueOnce({ ...fail, status: "refused", error: "refusal" });
    await drain();
    expect(await notes(refused.id)).toHaveLength(1);

    await owner`UPDATE tenants SET ai_daily_runs = 1 WHERE id = ${A.tenantId}`;
    const q = await open(A, { subject: "y" });
    await drain();
    expect((await notes(q.id))[0]).toContain("limite diário");
  });

  it("usa a conversa com o assistente, guardada como nota interna, para classificar", async () => {
    const A = await signup("Nota F");
    const t = await open(A, { subject: "Problema na tela" });
    await owner`INSERT INTO ticket_messages (tenant_id, ticket_id, visibility, author_type, body)
      VALUES (${A.tenantId}, ${t.id}, 'internal', 'agent', ${"Conversa com o assistente antes da abertura:\n\nCliente: é no BankPlus"})`;
    const spy = answer({});
    await drain();
    expect((spy.mock.calls[0]![0] as { intake: string }).intake).toContain("BankPlus");
  });
});
