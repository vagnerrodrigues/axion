import { randomUUID } from "node:crypto";
import postgres from "postgres";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import type { AssistantTools } from "../dist/ai/assistant/tools.js";
import type { TenantCtx } from "../dist/common/tenant.guard.js";

let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
let tools: AssistantTools;
const owner = postgres(process.env.DATABASE_URL!, { max: 1 });
const PASSWORD = "senha-muito-segura-123";

interface Session { tenantId: string; identityId: string; auth: { Authorization: string } }
interface Proposal { id: string; action: string; status: string; payload: Record<string, unknown>; result: { ticketId: string; number: number } | null }
interface Msg { id: string; role: string; content: string; meta: { status?: string; tools?: string[]; refs?: { key: string }[] }; proposals: Proposal[] }
type Event = { type: string; code?: string; delta?: string; conversationId?: string; name?: string; message?: Msg };

async function signup(tenantName: string): Promise<Session> {
  const r = await request(http).post("/v1/auth/signup")
    .send({ tenantName, name: "Admin", email: `as-${randomUUID()}@test.axion`, password: PASSWORD }).expect(201);
  const [m] = await owner`SELECT identity_id FROM memberships WHERE tenant_id = ${r.body.tenantId}`;
  return { tenantId: r.body.tenantId, identityId: m!.identity_id, auth: { Authorization: `Bearer ${r.body.token}` } };
}
/** Segunda pessoa da mesma organização: conta própria, vínculo criado direto no banco. */
async function colleague(of: Session, role: string): Promise<Session> {
  const email = `as-${randomUUID()}@test.axion`;
  const s = await request(http).post("/v1/auth/signup").send({ tenantName: "Outra", name: "Colega", email, password: PASSWORD }).expect(201);
  const [m] = await owner`SELECT identity_id FROM memberships WHERE tenant_id = ${s.body.tenantId}`;
  await owner`INSERT INTO memberships (tenant_id, identity_id, role) VALUES (${of.tenantId}, ${m!.identity_id}, ${role})`;
  await owner`UPDATE sessions SET tenant_id = ${of.tenantId} WHERE identity_id = ${m!.identity_id}`;
  return { tenantId: of.tenantId, identityId: m!.identity_id, auth: { Authorization: `Bearer ${s.body.token}` } };
}
const ctx = (s: Session, role: TenantCtx["role"]): TenantCtx => ({ tenantId: s.tenantId, identityId: s.identityId, role, ip: null });

async function say(s: Session, message: string, extra: Record<string, unknown> = {}) {
  const r = await request(http).post("/v1/ai/assistant/messages").set(s.auth).send({ message, ...extra }).expect(200);
  expect(r.headers["content-type"]).toContain("text/event-stream");
  const events = r.text.split("\n\n").filter((x) => x.startsWith("data: ")).map((x) => JSON.parse(x.slice(6)) as Event);
  return { events, conversationId: events[0]!.conversationId!, message: events.at(-1)!.message! };
}
const ticket = (s: Session, body: Record<string, unknown>) => request(http).post("/v1/tickets").set(s.auth).send(body).expect(201).then((r) => r.body);

beforeAll(async () => {
  const { createApp } = await import("../dist/app.factory.js");
  const mod = await import("../dist/ai/assistant/tools.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
  tools = app.get(mod.AssistantTools, { strict: false });
});
afterAll(async () => { await app?.close(); await owner.end(); });

describe("Assistente (provedor mock)", () => {
  it("responde com dado real, em streaming, e guarda a conversa com fontes e execução", async () => {
    const A = await signup("Assistente A");
    await ticket(A, { subject: "Nota fiscal rejeitada", priority: "critical" });
    const r = await say(A, "resumo da operação");
    expect(r.events[0]!.type).toBe("start");
    expect(r.events.filter((e) => e.type === "text").length).toBeGreaterThan(3);
    expect(r.events.filter((e) => e.type === "text").map((e) => e.delta).join("")).toBe(r.message.content);
    expect(r.message.content).toContain("**1** chamados em aberto");
    expect(r.message.meta).toMatchObject({ status: "ok", tools: ["operations_overview"], refs: [{ key: "#1" }] });

    const follow = await say(A, "#1", { conversationId: r.conversationId });
    expect(follow.message.content).toContain("Nota fiscal rejeitada");
    const conv = await request(http).get(`/v1/ai/assistant/conversations/${r.conversationId}`).set(A.auth).expect(200);
    expect(conv.body.messages.map((m: Msg) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);

    // Execução e auditoria não carregam o texto da conversa.
    const runs = await owner`SELECT status, output, requested_by FROM ai_runs WHERE tenant_id = ${A.tenantId} AND kind = 'assistant_chat'`;
    expect(runs).toHaveLength(2);
    expect(JSON.stringify(runs)).not.toContain("Nota fiscal");
    const audit = await owner`SELECT actor_type, metadata FROM audit_events WHERE tenant_id = ${A.tenantId} AND action = 'ai.assistant_chat'`;
    expect(audit).toHaveLength(2);
    expect(audit[0]).toMatchObject({ actor_type: "agent", metadata: { requestedBy: A.identityId } });
  });

  it("responde no idioma da tela", async () => {
    const A = await signup("Assistente i18n");
    expect((await say(A, "operations summary", { locale: "en" })).message.content).toContain("open tickets");
    expect((await say(A, "resumen", { locale: "es" })).message.content).toContain("tickets abiertos");
  });

  it("propõe chamado, só cria com a confirmação, e a decisão é única", async () => {
    const A = await signup("Assistente propõe");
    const r = await say(A, "abrir chamado: impressora parada");
    const [p] = r.message.proposals;
    expect(p).toMatchObject({ action: "assistant.create_ticket", status: "pending", payload: { ticket: { subject: "impressora parada" } } });
    expect((await request(http).get("/v1/tickets").set(A.auth)).body.items).toHaveLength(0);
    // Proposta de conversa não vira alerta no painel dos outros.
    expect((await request(http).get("/v1/insights/cockpit").set(A.auth)).body.ai.pendingApprovals).toBe(0);

    const ok = await request(http).post(`/v1/ai/approvals/${p!.id}/approve`).set(A.auth).send({}).expect(200);
    expect(ok.body.approval).toMatchObject({ status: "approved", result: { number: 1 } });
    const list = await request(http).get("/v1/tickets").set(A.auth);
    expect(list.body.items).toMatchObject([{ number: 1, subject: "impressora parada", channel: "chat" }]);
    await request(http).post(`/v1/ai/approvals/${p!.id}/approve`).set(A.auth).send({}).expect(409);
    const conv = await request(http).get(`/v1/ai/assistant/conversations/${r.conversationId}`).set(A.auth);
    expect(conv.body.messages[1].proposals[0]).toMatchObject({ status: "approved", result: { number: 1 } });
  });

  it("a conversa e a proposta são só da pessoa, até dentro da mesma organização", async () => {
    const A = await signup("Assistente privado");
    const boss = await colleague(A, "admin");
    const B = await signup("Assistente B");
    const r = await say(A, "abrir chamado: acesso ao SAP");
    for (const other of [boss, B]) {
      await request(http).get(`/v1/ai/assistant/conversations/${r.conversationId}`).set(other.auth).expect(404);
      await request(http).delete(`/v1/ai/assistant/conversations/${r.conversationId}`).set(other.auth).expect(404);
      await request(http).post("/v1/ai/assistant/messages").set(other.auth).send({ message: "oi", conversationId: r.conversationId }).expect(404);
      await request(http).post(`/v1/ai/approvals/${r.message.proposals[0]!.id}/approve`).set(other.auth).send({}).expect(404);
      expect((await request(http).get("/v1/ai/assistant/conversations").set(other.auth).expect(200)).body).toEqual([]);
    }
  });

  it("apagar a conversa cancela a proposta pendente", async () => {
    const A = await signup("Assistente apaga");
    const r = await say(A, "abrir chamado: teste");
    await request(http).delete(`/v1/ai/assistant/conversations/${r.conversationId}`).set(A.auth).expect(204);
    await request(http).post(`/v1/ai/approvals/${r.message.proposals[0]!.id}/approve`).set(A.auth).send({}).expect(404);
    const [ap] = await owner`SELECT status FROM ai_approvals WHERE id = ${r.message.proposals[0]!.id}`;
    expect(ap!.status).toBe("expired");
  });

  it("solicitante não usa; módulo desligado e limite diário barram antes de responder", async () => {
    const A = await signup("Assistente limites");
    const req = await colleague(A, "requester");
    await request(http).post("/v1/ai/assistant/messages").set(req.auth).send({ message: "oi" }).expect(403);
    await request(http).post("/v1/ai/assistant/messages").send({ message: "oi" }).expect(401);
    await request(http).post("/v1/ai/assistant/messages").set(A.auth).send({ message: "  " }).expect(400);
    await owner`UPDATE tenants SET ai_daily_runs = 1 WHERE id = ${A.tenantId}`;
    await say(A, "oi");
    const quota = await request(http).post("/v1/ai/assistant/messages").set(A.auth).send({ message: "oi" }).expect(429);
    expect(quota.body.code).toBe("ai_quota");
    await owner`UPDATE tenants SET modules = '{"ai": false}'::jsonb WHERE id = ${A.tenantId}`;
    await request(http).post("/v1/ai/assistant/messages").set(A.auth).send({ message: "oi" }).expect(403);
  });
});

describe("Ferramentas do assistente", () => {
  const run = async (s: Session, role: TenantCtx["role"], name: string, input: unknown = {}) => {
    const box = tools.toolbox(ctx(s, role));
    const out = await box.run(name, input);
    return { ...out, data: JSON.parse(out.content), box };
  };

  it("financeiro só para gestores; técnico soma apenas as próprias horas", async () => {
    const A = await signup("Ferramentas papéis");
    const tech = await colleague(A, "technician");
    const names = (role: TenantCtx["role"]) => tools.toolbox(ctx(A, role)).specs.map((t) => t.name);
    expect(names("admin")).toEqual(expect.arrayContaining(["profitability", "hour_banks"]));
    for (const role of ["technician", "coordinator"] as const) {
      expect(names(role)).not.toContain("profitability");
      expect((await run(A, role, "profitability", { from: "2026-01", to: "2026-12" })).data).toEqual({ error: "unknown_tool" });
    }
    const t = await ticket(A, { subject: "Horas", assigneeId: A.identityId });
    await request(http).post(`/v1/tickets/${t.id}/time-entries`).set(A.auth).send({ minutes: 90, workDate: "2026-12-10" }).expect(201);
    await request(http).post(`/v1/tickets/${t.id}/time-entries`).set(tech.auth).send({ minutes: 30, workDate: "2026-12-10" }).expect(201);
    const period = { from: "2026-12-01", to: "2026-12-31", group_by: "person" };
    expect((await run(A, "admin", "hours_stats", period)).data).toMatchObject({ scope: "whole_team", total_hours: 2 });
    // Pedir as horas de outra pessoa não fura a regra.
    expect((await run(tech, "technician", "hours_stats", { ...period, person_id: A.identityId })).data).toMatchObject({ scope: "only_the_person_asking", total_hours: 0.5 });
    const profit = await run(A, "admin", "profitability", { from: "2026-12", to: "2026-12" });
    expect(profit.isError).toBe(false);
    expect(profit.data).not.toHaveProperty("people");
  });

  it("consultas não atravessam organizações", async () => {
    const A = await signup("Ferramentas A");
    const B = await signup("Ferramentas B");
    const client = (await request(http).post("/v1/clients").set(A.auth).send({ name: "Metalúrgica Sigilosa" }).expect(201)).body;
    const t = await ticket(A, { subject: "Segredo do A", clientOrgId: client.id });
    expect((await run(B, "admin", "get_ticket", { id: t.id })).isError).toBe(true);
    expect((await run(B, "admin", "get_client", { client_id: client.id })).isError).toBe(true);
    expect((await run(B, "admin", "ticket_stats", { client_id: client.id })).data.total).toBe(0);
    for (const [name, input] of [["search_tickets", { q: "Segredo" }], ["search_clients", { q: "Sigilosa" }], ["operations_overview", {}]] as const)
      expect((await run(B, "admin", name, input)).content).not.toMatch(/Segredo|Sigilosa/);
    expect((await run(B, "admin", "propose_ticket", { subject: "x", client_id: client.id })).isError).toBe(true);
    expect((await run(B, "admin", "propose_ticket", { subject: "x", assignee_id: A.identityId })).data.error).toContain("not an active team member");
  });

  it("ticket_stats conta por grupo e por período; entrada inválida volta como erro para o modelo", async () => {
    const A = await signup("Ferramentas stats");
    await ticket(A, { subject: "a", priority: "high" });
    await ticket(A, { subject: "b", priority: "high" });
    await ticket(A, { subject: "c", priority: "low" });
    const r = await run(A, "technician", "ticket_stats", { group_by: "priority", status: "active" });
    expect(r.data).toMatchObject({ total: 3, has_more: false, groups: [{ key: "high", total: 2, active: 2 }, { key: "low", total: 1 }] });
    expect((await run(A, "technician", "ticket_stats", { created_to: "2020-01-01" })).data).toEqual({ total: 0, has_more: false, groups: [] });
    for (const g of ["none", "client", "assignee", "status", "type", "category", "month", "day"])
      expect((await run(A, "technician", "ticket_stats", { group_by: g })).data.total).toBe(3);
    expect((await run(A, "technician", "ticket_stats", { group_by: "1; DROP TABLE tickets" })).data.error).toBe("invalid_input");
    expect((await run(A, "technician", "toString")).data.error).toBe("unknown_tool");
  });

  it("todas as consultas sem parâmetro obrigatório rodam numa organização vazia", async () => {
    const A = await signup("Ferramentas vazia");
    for (const name of ["operations_overview", "search_tickets", "search_clients", "list_team", "list_problems", "list_changes", "sefaz_status", "hour_banks"]) {
      const r = await run(A, "admin", name);
      expect([name, r.isError]).toEqual([name, false]);
    }
  });

  it("mudança proposta não aplica se o chamado mudou depois", async () => {
    const A = await signup("Ferramentas mudança");
    const tech = await colleague(A, "technician");
    const t = await ticket(A, { subject: "Lento", priority: "low", assigneeId: tech.identityId });
    const propose = async () => {
      const { conversationId } = await say(A, "oi");
      const { box } = await run(A, "admin", "propose_ticket_update", { number: 1, priority: "high", assignee_id: A.identityId });
      const [runRow] = await owner`SELECT id FROM ai_runs WHERE target_id = ${conversationId}`;
      const [ap] = await owner`INSERT INTO ai_approvals (tenant_id, run_id, action, target_type, target_id, payload)
        VALUES (${A.tenantId}, ${runRow!.id}, ${box.proposals[0]!.action}, 'conversation', ${conversationId}, ${owner.json(box.proposals[0]!.payload as never)}) RETURNING id`;
      return ap!.id as string;
    };
    const stale = await propose();
    await request(http).patch(`/v1/tickets/${t.id}`).set(A.auth).send({ version: t.version, priority: "medium" }).expect(200);
    const r = await request(http).post(`/v1/ai/approvals/${stale}/approve`).set(A.auth).send({}).expect(409);
    expect(r.body.code).toBe("proposal_stale");
    const fresh = await propose();
    await request(http).post(`/v1/ai/approvals/${fresh}/approve`).set(A.auth).send({}).expect(200);
    const after = await request(http).get(`/v1/tickets/${t.id}`).set(A.auth);
    expect(after.body).toMatchObject({ priority: "high", assigneeId: A.identityId, status: "open" });
    expect((await run(A, "admin", "propose_ticket_update", { number: 1, priority: "high" })).data.error).toContain("nothing to change");
  });
});
