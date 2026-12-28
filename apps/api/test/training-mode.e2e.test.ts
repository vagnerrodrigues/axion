import { randomUUID } from "node:crypto";
import postgres from "postgres";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import type { PortalTools } from "../dist/ai/assistant/portal-tools.js";

let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
let tools: PortalTools;
const owner = postgres(process.env.DATABASE_URL!, { max: 1 });
const PASS = "senha-muito-segura-123";
type Auth = { Authorization: string };
let admin: Auth, ana: Auth;
let tenantId = "", anaContact = "", anaId = "", ticket = { id: "", number: 0 };

const post = (a: Auth, path: string, body: object = {}) => request(http).post(`/v1/${path}`).set(a).send(body);
const get = (a: Auth, path: string) => request(http).get(`/v1/${path}`).set(a);
const events = (text: string) => text.split("\n\n").filter((x) => x.startsWith("data: ")).map((x) => JSON.parse(x.slice(6)));
const train = async (message: string, extra: object = {}) => events((await post(admin, "ai/center/training/messages", { message, contactId: anaContact, ...extra }).expect(200)).text);
const run = async (name: string, input: object) => {
  const box = tools.toolbox({ tenantId, identityId: anaId, role: "requester", ip: null });
  const r = await box.run(name, input);
  return { ...r, data: JSON.parse(r.content), proposals: box.proposals };
};

beforeAll(async () => {
  const { createApp } = await import("../dist/app.factory.js");
  const p = await import("../dist/ai/assistant/portal-tools.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
  tools = app.get(p.PortalTools, { strict: false });
  const org = await request(http).post("/v1/auth/signup").send({ tenantName: "Prestador", name: "Admin", email: `tm-${randomUUID()}@test.axion`, password: PASS }).expect(201);
  admin = { Authorization: `Bearer ${org.body.token}` };
  tenantId = org.body.tenantId;
  const acme = (await post(admin, "clients", { name: "Acme" }).expect(201)).body.id;
  anaContact = (await post(admin, `clients/${acme}/contacts`, { name: "Ana", email: `${randomUUID()}@cli.test` }).expect(201)).body.id;
  const inv = await post(admin, `contacts/${anaContact}/portal-invite`).expect(201);
  const accepted = await request(http).post(`/v1/auth/invitations/${inv.body.token}/accept`).send({ name: "Ana", password: PASS }).expect(201);
  ana = { Authorization: `Bearer ${accepted.body.token}` };
  anaId = (await owner`SELECT identity_id FROM client_contacts WHERE id = ${anaContact}`)[0]!.identity_id;
  ticket = (await post(ana, "portal/tickets", { subject: "Impressora parada" }).expect(201)).body;
});
afterAll(async () => { await app?.close(); await owner.end(); });

describe("Encerrar pelo assistente do portal", () => {
  it("propõe, só muda com a confirmação do cliente, e resolvido não recebe complemento", async () => {
    const r = await run("propose_resolve", { number: ticket.number, note: "Voltou a imprimir." });
    expect(r.proposals).toMatchObject([{ action: "portal.resolve", payload: { note: "Voltou a imprimir." } }]);
    expect((await owner`SELECT status FROM tickets WHERE id = ${ticket.id}`)[0]!.status).toBe("new");

    // A proposta gravada é a que o cartão confirma.
    const [conv] = await owner`INSERT INTO ai_conversations (tenant_id, identity_id, title) VALUES (${tenantId}, ${anaId}, 't') RETURNING id`;
    const [aiRun] = await owner`INSERT INTO ai_runs (tenant_id, kind, target_type, target_id, provider, model, prompt_version, status, requested_by)
      VALUES (${tenantId}, 'portal_chat', 'conversation', ${conv!.id}, 'mock', 'mock', 'v', 'succeeded', ${anaId}) RETURNING id`;
    const [ap] = await owner`INSERT INTO ai_approvals (tenant_id, run_id, action, target_type, target_id, payload)
      VALUES (${tenantId}, ${aiRun!.id}, 'portal.resolve', 'conversation', ${conv!.id}, ${owner.json(r.proposals[0]!.payload as never)}) RETURNING id`;
    await post(ana, `portal/assistant/proposals/${ap!.id}/approve`).expect(200);

    const t = (await get(ana, `portal/tickets/${ticket.id}`).expect(200)).body;
    expect(t.status).toBe("resolved");
    expect(t.messages.at(-1)).toMatchObject({ body: "Voltou a imprimir.", mine: true });
    expect(await owner`SELECT 1 FROM audit_events WHERE tenant_id = ${tenantId} AND action = 'ticket.resolved'`).toHaveLength(1);

    expect((await run("propose_resolve", { number: ticket.number })).isError).toBe(true);
    expect((await post(ana, `portal/tickets/${ticket.id}/messages`, { body: "Parou de novo" }).expect(409)).body.code).toBe("ticket_closed");
    // Os testes abaixo precisam do chamado em aberto: só a equipe reabre.
    await owner`UPDATE tickets SET status = 'open', resolved_at = NULL WHERE id = ${ticket.id}`;
  });

  it("consulta a SEFAZ no portal e aceita os estados do jeito que vierem", async () => {
    for (const ufs of [undefined, "todos", "sp e mg", "SP,MG"]) expect((await run("sefaz_status", { ufs })).isError).toBe(false);
  });
});

describe("Modo treinamento", () => {
  it("conversa como o solicitante, mostra o porquê e não altera nada", async () => {
    expect((await get(ana, "ai/center/training/requesters")).status).toBe(403);
    expect((await get(admin, "ai/center/training/requesters").expect(200)).body).toMatchObject([{ id: anaContact, name: "Ana", client: "Acme", openTickets: [ticket.number] }]);

    const before = await owner`SELECT status, updated_at FROM tickets WHERE id = ${ticket.id}`;
    const ev = await train(`abrir chamado: nota fiscal não sai`);
    const msg = ev.at(-1).message;
    expect(msg.meta.trace.calls[0]).toMatchObject({ name: "propose_ticket", ok: true });
    expect(msg.meta.trace.proposals).toMatchObject([{ action: "portal.create_ticket" }]);
    expect(msg.proposals).toEqual([]);
    expect(await owner`SELECT 1 FROM ai_approvals WHERE target_id = ${ev[0].conversationId}`).toHaveLength(0);
    expect(await owner`SELECT 1 FROM tickets WHERE tenant_id = ${tenantId}`).toHaveLength(1);
    expect(await owner`SELECT status, updated_at FROM tickets WHERE id = ${ticket.id}`).toEqual(before);
    expect(await owner`SELECT kind FROM ai_runs WHERE target_id = ${ev[0].conversationId}`).toMatchObject([{ kind: "training_chat" }]);

    // Não aparece no assistente da equipe, e vale como avaliação do portal.
    expect((await get(admin, "ai/assistant/conversations").expect(200)).body).toEqual([]);
    await get(admin, `ai/assistant/conversations/${ev[0].conversationId}`).expect(404);
    await post(admin, "ai/assistant/messages", { message: "oi", conversationId: ev[0].conversationId }).expect(404);
    const saved = await request(http).put(`/v1/ai/assistant/messages/${msg.id}/feedback`).set(admin).send({ helped: false, correction: "Pergunte o erro." }).expect(200);
    expect((await get(admin, "ai/center/feedback").expect(200)).body.items).toMatchObject([{ id: saved.body.id, audience: "portal", correction: "Pergunte o erro." }]);
  });

  it("o Contexto da IA vai para o portal sem o campo interno, e aparece no porquê", async () => {
    const body = { erp: "SAP Business One 10", addons: "TaxOne: NF-e", glossary: "NFi = NF-e", about: "", internal: "SEGREDO-INTERNO" };
    await request(http).put("/v1/ai/center/context").set(ana).send(body).expect(403);
    await request(http).put("/v1/ai/center/context").set(admin).send(body).expect(204);
    await request(http).put("/v1/ai/center/context").set(admin).send({ ...body, about: "a".repeat(4000) }).expect(400);
    expect((await get(admin, "ai/center/context").expect(200)).body).toMatchObject({ ...body, budget: 4000 });
    const ev = await train("meus chamados");
    expect(ev.at(-1).message.meta.trace.guidance).toContain("Contexto da IA");

    const { environmentBlock } = await import("../dist/ai/assistant/prompt.js");
    expect(environmentBlock(body, "portal")).toContain("TaxOne");
    expect(environmentBlock(body, "portal")).not.toContain("SEGREDO");
    expect(environmentBlock(body, "staff")).toContain("SEGREDO");
  });
});

describe("Chat de ensino da organização", () => {
  const chat = async () => (await get(admin, "ai/center/training/teach").expect(200)).body as { id: string; proposal: { target: string; title: string; content: string } | null; status: string | null }[];

  it("propõe, só guarda o que a pessoa aprova, e cada gravação vira uma versão", async () => {
    await get(ana, "ai/center/training/teach").expect(403);
    await post(admin, "ai/center/training/teach", { message: "O addon TaxOne emite as notas" }).expect(204);
    const before = (await get(admin, "ai/center/context").expect(200)).body.addons;
    const msg = (await chat()).at(-1)!;
    expect(msg).toMatchObject({ status: "pending", proposal: { target: "addons" } });

    await post(admin, `ai/center/teach/${msg.id}/accept`, { ...msg.proposal, content: "TaxOne: emite NF-e" }).expect(204);
    expect((await get(admin, "ai/center/context").expect(200)).body.addons).toBe(`${before}\nTaxOne: emite NF-e`);
    await post(admin, `ai/center/teach/${msg.id}/accept`, msg.proposal!).expect(409);
    expect((await get(admin, "ai/center/context/versions").expect(200)).body).toHaveLength(2);

    await post(admin, "ai/center/training/teach", { message: "Quando pedirem relatório, peça o período" }).expect(204);
    const rule = (await chat()).at(-1)!;
    await post(admin, `ai/center/teach/${rule.id}/accept`, rule.proposal!).expect(204);
    expect((await get(admin, "ai/center/guidance").expect(200)).body.items.at(-1)).toMatchObject({ audience: "all", content: "Quando pedirem relatório, peça o período" });

    await post(admin, "ai/center/training/teach", { message: "Fechamos às dezoito horas" }).expect(204);
    const other = (await chat()).at(-1)!;
    await post(admin, `ai/center/teach/${other.id}/discard`).expect(204);
    expect((await chat()).at(-1)!.status).toBe("discarded");

    const stranger = await request(http).post("/v1/auth/signup").send({ tenantName: "Outra", name: "Bia", email: `b-${randomUUID()}@test.axion`, password: PASS }).expect(201);
    const s = { Authorization: `Bearer ${stranger.body.token}` };
    expect((await get(s, "ai/center/training/teach").expect(200)).body).toEqual([]);
    await post(s, `ai/center/teach/${other.id}/discard`).expect(404);
  });
});
