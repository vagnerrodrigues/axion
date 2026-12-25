import { randomUUID } from "node:crypto";
import postgres from "postgres";
import request from "supertest";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";

let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
const owner = postgres(process.env.DATABASE_URL!, { max: 1 });
const PASSWORD = "senha-muito-segura-123";

interface Session { tenantId: string; identityId: string; auth: { Authorization: string } }
async function signup(): Promise<Session> {
  const r = await request(http).post("/v1/auth/signup").send({ tenantName: "Treino", name: "Admin", email: `tr-${randomUUID()}@test.axion`, password: PASSWORD }).expect(201);
  const [m] = await owner`SELECT identity_id FROM memberships WHERE tenant_id = ${r.body.tenantId}`;
  return { tenantId: r.body.tenantId, identityId: m!.identity_id, auth: { Authorization: `Bearer ${r.body.token}` } };
}
async function colleague(of: Session, role: string): Promise<Session> {
  const s = await signup();
  await owner`INSERT INTO memberships (tenant_id, identity_id, role) VALUES (${of.tenantId}, ${s.identityId}, ${role})`;
  await owner`UPDATE sessions SET tenant_id = ${of.tenantId} WHERE identity_id = ${s.identityId}`;
  return { ...s, tenantId: of.tenantId };
}
async function say(s: Session, message: string) {
  const r = await request(http).post("/v1/ai/assistant/messages").set(s.auth).send({ message }).expect(200);
  const events = r.text.split("\n\n").filter((x) => x.startsWith("data: ")).map((x) => JSON.parse(x.slice(6)));
  return { conversationId: events[0].conversationId as string, message: events.at(-1).message as { id: string; content: string } };
}
const rate = (s: Session, id: string, body: object) => request(http).put(`/v1/ai/assistant/messages/${id}/feedback`).set(s.auth).send(body);
const center = (s: Session, path: string) => request(http).get(`/v1/ai/center/${path}`).set(s.auth);

beforeAll(async () => {
  const { createApp } = await import("../dist/app.factory.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
});
afterAll(async () => { await app?.close(); await owner.end(); });

it("a avaliação chega a quem cuida da IA, só do que foi avaliado, e vira orientação", async () => {
  const admin = await signup();
  const tech = await colleague(admin, "technician");
  const r = await say(tech, "resumo da operação");

  // Só a dona da conversa avalia; outra pessoa da mesma organização nem enxerga a mensagem.
  await rate(admin, r.message.id, { helped: false }).expect(404);
  await rate(tech, r.message.id, { helped: false, correction: "  Faltou o SLA.  " }).expect(200);
  const conv = await request(http).get(`/v1/ai/assistant/conversations/${r.conversationId}`).set(tech.auth).expect(200);
  expect(conv.body.messages.at(-1).feedback).toEqual({ helped: false, correction: "Faltou o SLA." });

  await center(tech, "feedback").expect(403);
  const list = (await center(admin, "feedback").expect(200)).body;
  expect(list.summary).toEqual({ helped: 0, notHelped: 1, pending: 1 });
  expect(list.items[0]).toMatchObject({ question: "resumo da operação", answer: r.message.content, correction: "Faltou o SLA.", audience: "staff" });

  const g = await request(http).post("/v1/ai/center/guidance").set(admin.auth)
    .send({ title: "Resumo", content: "Cite sempre o SLA.", feedbackId: list.items[0].id }).expect(201);
  expect((await center(admin, "feedback").expect(200)).body.summary.pending).toBe(0);
  expect((await center(admin, "guidance").expect(200)).body).toMatchObject({ budget: 4000, used: { staff: 24, portal: 24 }, items: [{ id: g.body.id, active: true, audience: "all" }] });

  // Reavaliar substitui; "ajudou" não guarda correção.
  await rate(tech, r.message.id, { helped: true, correction: "ignorada" }).expect(200);
  expect((await center(admin, "feedback?filter=all").expect(200)).body).toMatchObject({ summary: { helped: 1, notHelped: 0 }, items: [{ correction: null }] });
  const audit = await owner`SELECT metadata FROM audit_events WHERE tenant_id = ${admin.tenantId} AND action = 'ai.feedback'`;
  expect(audit).toHaveLength(2);
  expect(JSON.stringify(audit)).not.toContain("SLA");

  // Outra organização não vê nem mexe.
  const other = await signup();
  expect((await center(other, "feedback?filter=all").expect(200)).body.items).toEqual([]);
  await request(http).patch(`/v1/ai/center/guidance/${g.body.id}`).set(other.auth).send({ active: false }).expect(404);
  await request(http).delete(`/v1/ai/center/guidance/${g.body.id}`).set(other.auth).expect(404);
});

it("recusa orientação que estoura o teto, em vez de cortar calado", async () => {
  const admin = await signup();
  const add = (content: string, audience: string, active = true) => request(http).post("/v1/ai/center/guidance").set(admin.auth).send({ title: "t", content, audience, active });
  await add("a".repeat(1999), "staff").expect(201);
  await add("a".repeat(1999), "staff").expect(201);
  expect((await add("a", "staff").expect(409)).body.code).toBe("guidance_limit");
  expect((await add("a", "all").expect(409)).body.code).toBe("guidance_limit");
  await add("a".repeat(1999), "portal").expect(201);
  const off = await add("a", "staff", false).expect(201);
  await request(http).patch(`/v1/ai/center/guidance/${off.body.id}`).set(admin.auth).send({ active: true }).expect(409);
  await request(http).delete(`/v1/ai/center/guidance/${off.body.id}`).set(admin.auth).expect(204);
});

it("orientação ativa vai nas instruções, só para o público dela e só na própria organização", async () => {
  const admin = await signup(), other = await signup();
  const { AssistantService } = await import("../dist/ai/assistant/assistant.service.js");
  const svc = app.get(AssistantService, { strict: false });
  const add = (title: string, audience: string, active = true) => request(http).post("/v1/ai/center/guidance").set(admin.auth).send({ title, content: `regra ${title}`, audience, active }).expect(201);
  await add("Todos", "all");
  await add("Equipe", "staff");
  await add("Portal", "portal");
  await add("Desligada", "all", false);
  const prompt = async (s: Session, role: "admin" | "requester") =>
    (await svc.prepare({ tenantId: s.tenantId, identityId: s.identityId, role, ip: null }, { message: "oi", locale: "pt-BR" })).guidance;
  const staff = await prompt(admin, "admin"), portal = await prompt(admin, "requester");
  expect(staff).toContain("regra Equipe");
  expect(staff).toContain("regra Todos");
  expect(staff).not.toContain("regra Portal");
  expect(staff).not.toContain("regra Desligada");
  expect(portal).toContain("regra Portal");
  expect(portal).not.toContain("regra Equipe");
  expect(await prompt(other, "admin")).toBe("");
});
