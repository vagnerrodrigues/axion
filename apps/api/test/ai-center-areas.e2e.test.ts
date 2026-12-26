import { randomUUID } from "node:crypto";
import postgres from "postgres";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";

let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
const owner = postgres(process.env.DATABASE_URL!, { max: 1 });
interface Session { tenantId: string; auth: { Authorization: string } }

async function signup(tenantName: string): Promise<Session> {
  const r = await request(http).post("/v1/auth/signup")
    .send({ tenantName, name: "Admin", email: `ca-${randomUUID()}@test.axion`, password: "senha-muito-segura-123" }).expect(201);
  return { tenantId: r.body.tenantId, auth: { Authorization: `Bearer ${r.body.token}` } };
}
const get = (s: Session, path: string, status = 200) => request(http).get(`/v1/ai/center${path}`).set(s.auth).expect(status).then((r) => r.body);
const rule = (s: Session, title: string, content: string) => request(http).post("/v1/ai/center/guidance").set(s.auth).send({ title, content }).expect(201).then((r) => r.body);

beforeAll(async () => {
  const { createApp } = await import("../dist/app.factory.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
});
afterAll(async () => { await app?.close(); await owner.end(); });

describe("Central da IA: visão geral", () => {
  it("separa consumo por módulo, assunto e avaliação, só da própria organização", async () => {
    const [A, B] = [await signup("Áreas A"), await signup("Áreas B")];
    const category = await request(http).post("/v1/categories").set(A.auth).send({ name: "Fiscal" }).expect(201).then((r) => r.body);
    const ticket = await request(http).post("/v1/tickets").set(A.auth).send({ subject: "Nota rejeitada", priority: "low", categoryId: category.id }).expect(201).then((r) => r.body);
    await request(http).post(`/v1/tickets/${ticket.id}/ai/triage`).set(A.auth).expect(201);

    // Teste no Laboratório não conta como atendimento.
    await owner`INSERT INTO ai_runs (tenant_id, kind, target_type, target_id, provider, model, prompt_version, status)
      VALUES (${A.tenantId}, 'training_chat', 'conversation', ${randomUUID()}, 'mock', 'm', 'v', 'succeeded')`;

    const d = await get(A, "?days=7");
    expect(d.modules).toEqual([{ kind: "ticket_triage", count: 1 }]);
    expect(d.topics).toEqual([{ name: "Fiscal", count: 1 }]);
    expect(d.neededDecision).toBe(1);
    expect(d.quality).toHaveLength(7);
    expect(d.engine.connectionErrors24h).toBe(0);

    const other = await get(B, "?days=7");
    expect(other.totals.runs).toBe(0);
    expect(other.topics).toEqual([]);
    expect((await get(B, "/skills")).items.every((s: { active: boolean }) => s.active)).toBe(true);
  });
});

describe("Central da IA: conhecimento, integrações e orientações", () => {
  it("conta a base, confere conexões sem inventar e aponta o que falta com evidência", async () => {
    const A = await signup("Áreas C");
    expect(await get(A, "/knowledge")).toMatchObject({ published: 0, semantic: false });
    expect((await get(A, "/insights")).items.map((i: { key: string }) => i.key)).toEqual(["noKnowledge"]);

    const article = await request(http).post("/v1/kb/articles").set(A.auth).send({ title: "Certificado vencido", solution: "Instalar o novo certificado." }).expect(201).then((r) => r.body);
    await request(http).patch(`/v1/kb/articles/${article.id}`).set(A.auth).send({ status: "published" }).expect(200);
    expect((await get(A, "/knowledge")).published).toBe(1);
    expect((await get(A, "/insights")).items).toEqual([]);

    const { items } = await get(A, "/integrations");
    const status = Object.fromEntries(items.map((i: { key: string; status: string }) => [i.key, i.status]));
    expect(status).toMatchObject({ database: "up", model: "off", embeddings: "off", stt: "off", email: "off", api: "off", webhooks: "off" });
  });
});

describe("Central da IA: governança", () => {
  it("guarda o que mudou, restaura regra alterada ou excluída e não mistura organizações", async () => {
    const [A, B] = [await signup("Áreas D"), await signup("Áreas E")];
    const r = await rule(A, "Nota rejeitada", "Peça o código.");
    await request(http).patch(`/v1/ai/center/guidance/${r.id}`).set(A.auth).send({ content: "Peça o número." }).expect(200);
    await request(http).patch("/v1/tenant").set(A.auth).send({ assistantName: "Lívia" }).expect(200);

    const g = await get(A, "/governance");
    expect(g.production).toMatchObject({ assistantName: "Lívia", rules: { active: 1, total: 1 } });
    const [renamed, edited] = g.history;
    expect(renamed).toMatchObject({ action: "tenant.updated", before: { assistantName: null }, after: { assistantName: "Lívia" }, restorable: false });
    expect(edited).toMatchObject({ action: "ai.guidance_updated", before: { content: "Peça o código." }, after: { content: "Peça o número." }, restorable: true, actor: "Admin" });

    // Outra organização não vê nem restaura o que não é dela.
    expect((await get(B, "/governance")).history).toEqual([]);
    await request(http).post(`/v1/ai/center/governance/restore/${edited.id}`).set(B.auth).expect(404);

    await request(http).post(`/v1/ai/center/governance/restore/${edited.id}`).set(A.auth).expect(200);
    expect((await get(A, "/guidance")).items[0].content).toBe("Peça o código.");

    await request(http).delete(`/v1/ai/center/guidance/${r.id}`).set(A.auth).expect(204);
    const gone = (await get(A, "/governance")).history[0];
    expect(gone).toMatchObject({ action: "ai.guidance_deleted", subject: "Nota rejeitada", restorable: true });
    await request(http).post(`/v1/ai/center/governance/restore/${gone.id}`).set(A.auth).expect(200);
    expect((await get(A, "/guidance")).items).toHaveLength(1);
  });

  it("recusa quem não é admin nem gestor", async () => {
    const A = await signup("Áreas F");
    await owner`UPDATE memberships SET role = 'technician' WHERE tenant_id = ${A.tenantId}`;
    for (const path of ["/knowledge", "/integrations", "/insights", "/governance"]) await get(A, path, 403);
    await request(http).post("/v1/ai/center/governance/restore/1").set(A.auth).expect(403);
  });
});
