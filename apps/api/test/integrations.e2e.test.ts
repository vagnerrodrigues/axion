import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import postgres from "postgres";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { INestApplication } from "@nestjs/common";
import { buildBpmn, type BuildFlow, type BuildNode } from "@axion/flow";

let app: INestApplication;
let server: ReturnType<INestApplication["getHttpServer"]>;
let worker: { runOnce(): Promise<number> };
const owner = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });

type Auth = { Authorization: string };
interface Org { tenantId: string; auth: Auth; id: string }
async function signup(name: string): Promise<Org> {
  const r = await request(server).post("/v1/auth/signup").send({ tenantName: name, name: "Admin", email: `in-${randomUUID()}@test.axion`, password: "senha-muito-segura-123" }).expect(201);
  const auth = { Authorization: `Bearer ${r.body.token}` };
  return { tenantId: r.body.tenantId, auth, id: (await request(server).get("/v1/auth/me").set(auth).expect(200)).body.identity.id };
}
const get = async (a: Auth, path: string) => (await request(server).get(`/v1/${path}`).set(a).expect(200)).body;
const post = (a: Auth, path: string, body: object = {}) => request(server).post(`/v1/${path}`).set(a).send(body);
const drain = async () => { for (let i = 0; i < 50 && (await worker.runOnce()); i++); };
async function token(o: Org, scopes: string[]) {
  const r = await post(o.auth, "api-tokens", { name: "Monitoramento", scopes }).expect(201);
  return { id: r.body.id as string, raw: r.body.token as string, auth: { Authorization: `Bearer ${r.body.token}` } };
}

beforeAll(async () => {
  const { createApp } = await import("../dist/app.factory.js");
  const { FlowWorker } = await import("../dist/flow/flow.worker.js");
  app = await createApp();
  await app.init();
  server = app.getHttpServer();
  worker = app.get(FlowWorker, { strict: false });
});
beforeEach(async () => { vi.unstubAllEnvs(); await owner`DELETE FROM flow_events`; await owner`DELETE FROM webhook_deliveries`; await owner`UPDATE flow_jobs SET run_after = NULL WHERE run_after IS NOT NULL`; });
afterAll(async () => { await app?.close(); await owner.end(); });

describe("token de API", () => {
  it("aparece uma vez, age em nome de quem criou e só nos escopos dados", async () => {
    const A = await signup("Tok A"), B = await signup("Tok B");
    const t = await token(A, ["tickets:read", "tickets:write"]);
    expect(t.raw).toMatch(/^axn_[\w-]{43}$/);
    const listed = JSON.stringify(await get(A.auth, "api-tokens"));
    expect(listed).toContain("Monitoramento");
    expect(listed).not.toContain(t.raw);
    const [db] = await owner`SELECT token_hash FROM api_tokens WHERE id = ${t.id}`;
    expect(db!.token_hash).not.toContain(t.raw);

    const k = (await post(t.auth, "tickets", { subject: "Disco cheio" }).expect(201)).body;
    expect(k).toMatchObject({ channel: "api", createdById: A.id, tenantId: A.tenantId });
    const [log] = await owner`SELECT actor_id, metadata FROM audit_events WHERE action = 'ticket.created' AND target_id = ${k.id}`;
    expect(log).toMatchObject({ actor_id: A.id, metadata: { via: "api", apiToken: "Monitoramento" } });
    expect((await get(t.auth, "tickets")).items).toHaveLength(1);
    await request(server).get(`/v1/tickets/${(await post(B.auth, "tickets", { subject: "De outro" }).expect(201)).body.id}`).set(t.auth).expect(404);

    expect((await request(server).get("/v1/clients").set(t.auth).expect(403)).body).toMatchObject({ code: "missing_scope", scope: "clients:read" });
    // Fora do que é público, token não entra, mesmo sendo de administrador.
    for (const path of ["api-tokens", "auth/me", "team/members", "webhook-endpoints", "notifications", "business/profitability"]) {
      const r = await request(server).get(`/v1/${path}`).set(t.auth);
      expect([path, r.status, r.body.code]).toEqual([path, 403, "token_not_allowed"]);
    }
    await post(t.auth, "api-tokens", { name: "filho", scopes: ["tickets:read"] }).expect(403);
  });

  it("revogado, vencido, inventado ou de quem saiu da equipe não entra", async () => {
    const A = await signup("Tok fim");
    const t = await token(A, ["tickets:read"]);
    await request(server).get("/v1/tickets").set({ Authorization: "Bearer axn_inventado" }).expect(401);
    await owner`UPDATE api_tokens SET expires_at = now() - interval '1 minute' WHERE id = ${t.id}`;
    await request(server).get("/v1/tickets").set(t.auth).expect(401);
    await owner`UPDATE api_tokens SET expires_at = NULL WHERE id = ${t.id}`;
    await owner`UPDATE memberships SET deactivated_at = now() WHERE identity_id = ${A.id}`;
    await request(server).get("/v1/tickets").set(t.auth).expect(403);
    await owner`UPDATE memberships SET deactivated_at = NULL WHERE identity_id = ${A.id}`;
    await request(server).get("/v1/tickets").set(t.auth).expect(200);
    await request(server).delete(`/v1/api-tokens/${t.id}`).set(A.auth).expect(204);
    await request(server).get("/v1/tickets").set(t.auth).expect(401);
    await request(server).delete(`/v1/api-tokens/${t.id}`).set(A.auth).expect(404);
  });
});

describe("OpenAPI", () => {
  it("publica só as rotas com escopo, com os campos que elas validam", async () => {
    const doc = (await request(server).get("/v1/openapi.json").expect(200)).body;
    const ops = Object.entries(doc.paths as Record<string, Record<string, { "x-scope"?: string }>>).flatMap(([p, m]) => Object.keys(m).map((k) => `${k} ${p}`));
    expect(ops).toEqual(expect.arrayContaining(["get /v1/tickets", "post /v1/tickets", "patch /v1/tickets/{id}", "get /v1/clients/{id}", "post /v1/flows/{id}/run", "post /v1/hooks/{token}"]));
    expect(ops.filter((o) => /auth|token[^}]|team|platform/.test(o))).toEqual([]);
    const create = doc.paths["/v1/tickets"].post;
    expect(create.requestBody.content["application/json"].schema).toMatchObject({ required: ["subject"], properties: { priority: { enum: ["critical", "high", "medium", "low"] } } });
    expect(doc.paths["/v1/tickets"].get.parameters.map((p: { name: string }) => p.name)).toEqual(expect.arrayContaining(["status", "limit"]));
  });
});

describe("webhook de entrada", () => {
  const draw = (config: object, nodes: BuildNode[], flows: BuildFlow[]) => ({ name: "Alerta", xml: buildBpmn({ id: "p", name: "Alerta", nodes: [{ id: "S", kind: "start", at: [0, 0], trigger: "webhook.received", config: config as Record<string, unknown> }, ...nodes, { id: "E", kind: "end", at: [4, 0] }], flows }) });
  async function live(o: Org, body: object) {
    const f = (await post(o.auth, "flows", body).expect(201)).body;
    const r = await post(o.auth, `flows/${f.id}/publish`, { rev: f.rev });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const h = (await post(o.auth, `flows/${f.id}/hook`).expect(201)).body;
    return { id: f.id as string, path: h.path as string };
  }
  const send = (path: string, body: object, key?: string) => { const r = request(server).post(path); return (key ? r.set("Idempotency-Key", key) : r).send(body); };

  it("abre o chamado com os dados recebidos e segue trabalhando nele, uma vez por chave", async () => {
    const A = await signup("Hook in");
    const f = await live(A, draw({ condition: '${event.body.severity != "info"}' }, [
      { id: "C", kind: "action", at: [1, 0], action: "ticket.create", config: { subject: "[{{event.body.host}}] {{event.body.title}}", description: "Severidade {{event.body.severity}}", priority: "critical" } },
      { id: "N", kind: "action", at: [2, 0], action: "ticket.comment", config: { body: "Aberto pelo monitoramento, chamado {{ticket.number}}" } },
      { id: "T", kind: "task", at: [3, 0], name: "Atender", config: { assignee: "ticket_assignee" } },
    ], [{ from: "S", to: "C" }, { from: "C", to: "N" }, { from: "N", to: "T" }, { from: "T", to: "E" }]));
    expect((await send(f.path, { severity: "info", title: "x" }).expect(200)).body).toEqual({ started: false, reason: "condition" });
    const first = (await send(f.path, { severity: "high", host: "srv-01", title: "Disco cheio" }, "alerta-1").expect(200)).body;
    expect(first.started).toBe(true);
    expect((await send(f.path, { severity: "high", host: "srv-01", title: "Disco cheio" }, "alerta-1").expect(200)).body).toEqual({ started: false, reason: "duplicate", instanceId: first.instanceId });
    await drain();
    const run = await get(A.auth, `flows/instances/${first.instanceId}`);
    expect(run).toMatchObject({ status: "running", ticketNumber: 1, ticketSubject: "[srv-01] Disco cheio", triggerType: "webhook.received" });
    const t = await get(A.auth, `tickets/${run.ticketId}`);
    expect(t).toMatchObject({ priority: "critical", channel: "api", createdByType: "system" });
    expect(JSON.stringify(t)).toContain("Aberto pelo monitoramento, chamado 1");
    expect(await get(A.auth, "flows/tasks?scope=all")).toMatchObject([{ name: "Atender", ticketNumber: 1 }]);
    expect((await get(A.auth, "tickets")).items).toHaveLength(1);
    expect((await post(A.auth, `flows/${f.id}/run`, { ticketId: run.ticketId }).expect(409)).body.code).toBe("webhook_only");
  });

  it("liga a um chamado que já existe e recusa quando não acha", async () => {
    const A = await signup("Hook link"), B = await signup("Hook outro");
    await post(B.auth, "tickets", { subject: "1" }).expect(201); await post(B.auth, "tickets", { subject: "2 de B" }).expect(201);
    const k = (await post(A.auth, "tickets", { subject: "Troca de disco" }).expect(201)).body;
    const f = await live(A, draw({ ticketNumber: "{{event.body.ticket}}" }, [{ id: "N", kind: "action", at: [1, 0], action: "ticket.comment", config: { body: "Peça {{event.body.part}} chegou" } }], [{ from: "S", to: "N" }, { from: "N", to: "E" }]));
    expect((await send(f.path, { ticket: 2, part: "x" }).expect(422)).body.code).toBe("ticket_not_found"); // o 2 é de outra organização
    await send(f.path, { ticket: "#1", part: "SSD" }).expect(200);
    await drain();
    expect(JSON.stringify(await get(A.auth, `tickets/${k.id}`))).toContain("Peça SSD chegou");
  });

  it("endereço trocado, removido, fluxo pausado ou corpo grande demais: não inicia", async () => {
    const A = await signup("Hook fim");
    const f = await live(A, draw({}, [{ id: "N", kind: "action", at: [1, 0], action: "notify", config: { to: ["managers"], title: "{{event.body.msg}}" } }], [{ from: "S", to: "N" }, { from: "N", to: "E" }]));
    const now = (await post(A.auth, `flows/${f.id}/hook`).expect(201)).body.path;
    await send(f.path, { msg: "a" }).expect(404);
    await send(now, { msg: "x".repeat(70_000) }).expect(413);
    await send(now, { msg: "sem chamado" }).expect(200);
    await drain();
    expect((await get(A.auth, "notifications")).items[0]).toMatchObject({ title: "sem chamado", link: expect.stringMatching(/^\/flows\/runs\//) });
    await post(A.auth, `flows/${f.id}/pause`).expect(200);
    await send(now, { msg: "a" }).expect(409);
    await request(server).delete(`/v1/flows/${f.id}/hook`).set(A.auth).expect(204);
    await send(now, { msg: "a" }).expect(404);
    const B = await signup("Hook B");
    await post(B.auth, `flows/${f.id}/hook`).expect(404);
  });
});

describe("eventos de saída", () => {
  const hits: { headers: http.IncomingHttpHeaders; body: { type: string; ticket: { number: number } | null; data: object } }[] = [];
  let status = 200;
  const target = http.createServer((req, res) => {
    let body = ""; req.on("data", (c) => (body += c)); req.on("end", () => { hits.push({ headers: req.headers, body: JSON.parse(body) }); res.writeHead(status).end(); });
  });
  beforeAll(() => new Promise<void>((r) => { target.listen(0, "127.0.0.1", r); }));
  afterAll(() => { target.close(); });

  it("envia só o que foi assinado, registra a falha e deixa reenviar", async () => {
    vi.stubEnv("WEBHOOK_ALLOW_PRIVATE", "on");
    const A = await signup("Out");
    const ep = (await post(A.auth, "webhook-endpoints", { name: "BI", url: `http://127.0.0.1:${(target.address() as AddressInfo).port}/`, events: ["ticket.created", "ticket.created"] }).expect(201)).body;
    expect(ep.events).toEqual(["ticket.created"]);
    const t = (await post(A.auth, "tickets", { subject: "Novo" }).expect(201)).body;
    await post(A.auth, `tickets/${t.id}/assume`).expect(200);
    await post(A.auth, `tickets/${t.id}/messages`, { body: "oi" }).expect(201); // não assinado
    await drain();
    expect(hits).toHaveLength(1);
    expect(hits[0]!.body).toMatchObject({ type: "ticket.created", ticket: { number: 1, subject: "Novo" } });
    expect(hits[0]!.headers["x-axion-signature"]).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);

    status = 400;
    await post(A.auth, `webhook-endpoints/${ep.id}/ping`).expect(201);
    await drain();
    const log = (await get(A.auth, `webhook-endpoints/${ep.id}/deliveries`)).items;
    expect(log).toMatchObject([{ event: "ping", status: "failed", responseStatus: 400, attempts: 1 }, { event: "ticket.created", status: "delivered", responseStatus: 200, ticketNumber: 1 }]);
    status = 200;
    await post(A.auth, `webhook-endpoints/${ep.id}/deliveries/${log[1].id}/retry`).expect(409);
    await post(A.auth, `webhook-endpoints/${ep.id}/deliveries/${log[0].id}/retry`).expect(200);
    await drain();
    expect((await get(A.auth, `webhook-endpoints/${ep.id}/deliveries`)).items[0]).toMatchObject({ event: "ping", status: "delivered" });
    expect(hits.at(-1)!.headers["x-axion-delivery"]).toBe(log[0].id);
    const B = await signup("Out B");
    expect((await get(B.auth, `webhook-endpoints/${ep.id}/deliveries`)).items).toEqual([]);
    await post(B.auth, `webhook-endpoints/${ep.id}/ping`).expect(404);
  });
});
