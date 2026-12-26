import { randomUUID } from "node:crypto";
import postgres from "postgres";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import type { PortalTools } from "../dist/ai/assistant/portal-tools.js";
import type { AssistantTools } from "../dist/ai/assistant/tools.js";
import type { TenantCtx } from "../dist/common/tenant.guard.js";

let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
let tools: PortalTools;
let staffTools: AssistantTools;
const owner = postgres(process.env.DATABASE_URL!, { max: 1 });
const PASS = "senha-muito-segura-123";
type Auth = { Authorization: string };
interface Msg { content: string; meta: { status?: string; tools?: string[]; refs?: { key: string }[] }; proposals: { id: string; action: string; status: string; payload: Record<string, unknown> }[] }

let staff: Auth, ana: Auth, bruno: Auth;
let tenantId = "", staffId = "", anaId = "", mine = "", closed = "";
const ctx = (identityId: string): TenantCtx => ({ tenantId, identityId, role: "requester", ip: null });
const post = (a: Auth, path: string, body: object = {}) => request(http).post(`/v1/${path}`).set(a).send(body);

async function portalUser(clientId: string, name: string): Promise<Auth> {
  const c = await post(staff, `clients/${clientId}/contacts`, { name, email: `${randomUUID()}@cli.test` }).expect(201);
  const inv = await post(staff, `contacts/${c.body.id}/portal-invite`).expect(201);
  const r = await request(http).post(`/v1/auth/invitations/${inv.body.token}/accept`).send({ name, password: PASS }).expect(201);
  return { Authorization: `Bearer ${r.body.token}` };
}
async function say(a: Auth, message: string, extra: object = {}) {
  const r = await post(a, "portal/assistant/messages", { message, ...extra }).expect(200);
  const events = r.text.split("\n\n").filter((x) => x.startsWith("data: ")).map((x) => JSON.parse(x.slice(6)));
  return { conversationId: events[0].conversationId as string, message: events.at(-1).message as Msg };
}
const run = async (identityId: string, name: string, input: object) => {
  const box = tools.toolbox(ctx(identityId));
  const r = await box.run(name, input);
  return { ...r, data: JSON.parse(r.content), proposals: box.proposals };
};

beforeAll(async () => {
  const { createApp } = await import("../dist/app.factory.js");
  const p = await import("../dist/ai/assistant/portal-tools.js");
  const s = await import("../dist/ai/assistant/tools.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
  tools = app.get(p.PortalTools, { strict: false });
  staffTools = app.get(s.AssistantTools, { strict: false });

  const org = await request(http).post("/v1/auth/signup").send({ tenantName: "Prestador", name: "Admin", email: `pa-${randomUUID()}@test.axion`, password: PASS }).expect(201);
  staff = { Authorization: `Bearer ${org.body.token}` };
  tenantId = org.body.tenantId;
  staffId = (await owner`SELECT identity_id FROM memberships WHERE tenant_id = ${tenantId}`)[0]!.identity_id;
  const acme = (await post(staff, "clients", { name: "Acme" }).expect(201)).body.id;
  ana = await portalUser(acme, "Ana");
  bruno = await portalUser(acme, "Bruno");
  anaId = (await owner`SELECT identity_id FROM client_contacts WHERE tenant_id = ${tenantId} AND name = 'Ana'`)[0]!.identity_id;

  mine = (await post(ana, "portal/tickets", { subject: "Impressora da Ana", description: "Sem tinta 100%" }).expect(201)).body.id;
  closed = (await post(ana, "portal/tickets", { subject: "Antigo da Ana" }).expect(201)).body.id;
  await post(bruno, "portal/tickets", { subject: "Impressora do Bruno" }).expect(201);
  await post(staff, `tickets/${mine}/assume`).expect(200);
  await post(staff, `tickets/${mine}/messages`, { body: "NOTA-SECRETA cliente devendo", visibility: "internal" }).expect(201);
  await post(staff, `tickets/${mine}/messages`, { body: "Estamos verificando" }).expect(201);
  await owner`UPDATE tickets SET status = 'closed' WHERE id = ${closed}`;
});
afterAll(async () => { await app?.close(); await owner.end(); });

describe("Assistente no portal do cliente", () => {
  it("só tem ferramentas do portal: nada de equipe, horas, custos ou outros clientes", () => {
    const names = tools.toolbox(ctx(anaId)).specs.map((s) => s.name);
    expect(names).toEqual(["search_tickets", "get_ticket", "search_knowledge", "list_services", "sefaz_status", "propose_resolve", "propose_ticket", "propose_reply"]);
    expect(staffTools.toolbox({ ...ctx(staffId), role: "technician" }).specs.map((s) => s.name)).toContain("operations_overview");
  });

  it("vê só os próprios chamados e só mensagens públicas, sem marcar como lido", async () => {
    const all = await run(anaId, "search_tickets", {});
    expect(all.data.items.map((t: { subject: string }) => t.subject).sort()).toEqual(["Antigo da Ana", "Impressora da Ana"]);
    expect((await run(anaId, "search_tickets", { q: "impressora", only_open: true })).data.items).toHaveLength(1);
    // Curinga digitado é texto, não padrão.
    expect((await run(anaId, "search_tickets", { q: "100%" })).data.items).toHaveLength(1);
    expect((await run(anaId, "search_tickets", { q: "%_%" })).data.items).toHaveLength(0);

    const t = await run(anaId, "get_ticket", { id: mine });
    expect(t.data.last_messages).toMatchObject([{ by: "support_team", body: "Estamos verificando" }]);
    expect(t.content).not.toMatch(/NOTA-SECRETA|hours|assignee|sla|contract/i);
    expect(await owner`SELECT 1 FROM ticket_reads WHERE ticket_id = ${mine}`).toHaveLength(0);

    const [other] = await owner`SELECT id, number FROM tickets WHERE tenant_id = ${tenantId} AND subject = 'Impressora do Bruno'`;
    expect(await run(anaId, "get_ticket", { number: Number(other!.number) })).toMatchObject({ isError: true });
    expect(await run(anaId, "get_ticket", { id: other!.id })).toMatchObject({ isError: true });
    expect(await run(anaId, "propose_reply", { number: Number(other!.number), body: "oi" })).toMatchObject({ isError: true, proposals: [], data: { error: expect.stringContaining("not found") } });
  });

  it("abre chamado só depois da confirmação, em nome do cliente", async () => {
    const r = await say(ana, "abrir chamado: teclado quebrado");
    expect(r.message.proposals).toMatchObject([{ action: "portal.create_ticket", status: "pending" }]);
    const count = async () => (await request(http).get("/v1/portal/tickets").set(ana).expect(200)).body.length;
    expect(await count()).toBe(2);
    const id = r.message.proposals[0]!.id;
    // Nem outro cliente nem a equipe decidem por ela.
    await post(bruno, `portal/assistant/proposals/${id}/approve`).expect(404);
    await post(staff, `ai/approvals/${id}/approve`).expect(404);
    const ok = await post(ana, `portal/assistant/proposals/${id}/approve`).expect(200);
    expect(Object.keys(ok.body.approval).sort()).toEqual(["id", "result", "status"]);
    expect(await count()).toBe(3);
    const t = await request(http).get(`/v1/tickets/${ok.body.approval.result.ticketId}`).set(staff).expect(200);
    expect(t.body).toMatchObject({ subject: "teclado quebrado", channel: "portal", requesterIdentityId: anaId, client: { name: "Acme" } });
    await post(ana, `portal/assistant/proposals/${id}/approve`).expect(409);
  });

  it("responde num chamado próprio com confirmação; encerrado não aceita", async () => {
    const [m] = await owner`SELECT number FROM tickets WHERE id = ${mine}`;
    const [c] = await owner`SELECT number FROM tickets WHERE id = ${closed}`;
    expect(await run(anaId, "propose_reply", { number: Number(c!.number), body: "oi" })).toMatchObject({ isError: true, data: { error: expect.stringContaining("closed") } });
    const { proposals } = await run(anaId, "propose_reply", { number: Number(m!.number), body: "Já troquei a tinta" });
    const conv = await say(ana, "meus chamados");
    const [r] = await owner`SELECT id FROM ai_runs WHERE target_id = ${conv.conversationId}`;
    const [ap] = await owner`INSERT INTO ai_approvals (tenant_id, run_id, action, target_type, target_id, payload)
      VALUES (${tenantId}, ${r!.id}, ${proposals[0]!.action}, 'conversation', ${conv.conversationId}, ${owner.json(proposals[0]!.payload as never)}) RETURNING id`;
    await post(ana, `portal/assistant/proposals/${ap!.id}/approve`).expect(200);
    const t = await request(http).get(`/v1/portal/tickets/${mine}`).set(ana).expect(200);
    expect(t.body.messages.at(-1)).toMatchObject({ body: "Já troquei a tinta", mine: true });
  });

  it("rotas separadas por papel e conversa privada", async () => {
    await request(http).get("/v1/ai/assistant/conversations").set(ana).expect(403);
    await post(ana, "ai/assistant/messages", { message: "oi" }).expect(403);
    await request(http).get("/v1/portal/assistant/conversations").set(staff).expect(403);
    const st = await request(http).get("/v1/portal/assistant/status").set(ana).expect(200);
    expect(st.body).toEqual({ enabled: true, moduleEnabled: true, provider: "mock", available: true, assistantName: null });
    const { conversationId } = await say(ana, "meus chamados");
    await request(http).get(`/v1/portal/assistant/conversations/${conversationId}`).set(bruno).expect(404);
    await request(http).get(`/v1/portal/assistant/conversations/${conversationId}`).set(ana).expect(200);
  });

  it("quem saiu da equipe e virou solicitante não reabre conversa nem confirma proposta da equipe", async () => {
    const email = `ex-${randomUUID()}@test.axion`;
    const s = await request(http).post("/v1/auth/signup").send({ tenantName: "Outra", name: "Ex", email, password: PASS }).expect(201);
    const ex = { Authorization: `Bearer ${s.body.token}` };
    const [m] = await owner`SELECT identity_id FROM memberships WHERE tenant_id = ${s.body.tenantId}`;
    await owner`INSERT INTO memberships (tenant_id, identity_id, role) VALUES (${tenantId}, ${m!.identity_id}, 'technician')`;
    await owner`UPDATE sessions SET tenant_id = ${tenantId} WHERE identity_id = ${m!.identity_id}`;
    const old = await post(ex, "ai/assistant/messages", { message: "abrir chamado: interno" }).expect(200);
    const events = old.text.split("\n\n").filter((x) => x.startsWith("data: ")).map((x) => JSON.parse(x.slice(6)));
    await owner`UPDATE memberships SET role = 'requester' WHERE tenant_id = ${tenantId} AND identity_id = ${m!.identity_id}`;
    expect((await request(http).get("/v1/portal/assistant/conversations").set(ex).expect(200)).body).toEqual([]);
    await request(http).get(`/v1/portal/assistant/conversations/${events[0].conversationId}`).set(ex).expect(404);
    await post(ex, "portal/assistant/messages", { message: "oi", conversationId: events[0].conversationId }).expect(404);
    await post(ex, `portal/assistant/proposals/${events.at(-1).message.proposals[0].id}/approve`).expect(404);
  });

  it("a Central da IA mostra o uso do portal sem o texto da conversa", async () => {
    await say(ana, "abrir chamado: SEGREDO-DA-CONVERSA");
    const r = await request(http).get("/v1/ai/center/runs").set(staff).expect(200);
    expect(r.body.items[0]).toMatchObject({ kind: "portal_chat", requestedBy: "Ana", tools: ["propose_ticket"], approvals: [{ action: "portal.create_ticket", status: "pending" }] });
    expect(r.text).not.toContain("SEGREDO-DA-CONVERSA");
  });

  it("o admin define o teto diário por cliente, e sem teto não bloqueia", async () => {
    await request(http).patch("/v1/tenant").set(staff).send({ aiPortalDailyRuns: 0 }).expect(400);
    await request(http).patch("/v1/tenant").set(ana).send({ aiPortalDailyRuns: 1 }).expect(403);
    try {
      expect((await request(http).patch("/v1/tenant").set(staff).send({ aiPortalDailyRuns: 1 }).expect(200)).body.aiPortalDailyRuns).toBe(1);
      await say(bruno, "meus chamados");
      expect((await post(bruno, "portal/assistant/messages", { message: "de novo" }).expect(429)).body.code).toBe("ai_person_quota");
      await post(staff, "ai/assistant/messages", { message: "resumo" }).expect(200);
    } finally {
      await request(http).patch("/v1/tenant").set(staff).send({ aiPortalDailyRuns: null }).expect(200);
    }
    await say(bruno, "de novo");
  });
});
