import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import type { AssistantTools } from "../dist/ai/assistant/tools.js";
import type { SKILLS as Skills } from "../dist/ai/center/skills.js";

let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
let tools: AssistantTools;
let SKILLS: typeof Skills;
const owner = postgres(process.env.DATABASE_URL!, { max: 1 });
const PASSWORD = "senha-muito-segura-123";
interface Session { tenantId: string; identityId: string; auth: { Authorization: string } }
interface Run { id: string; kind: string; status: string; demo: boolean; tools: string[]; ticket: { number: number } | null; approvals: { action: string; status: string; decidedBy: string | null }[] }

async function signup(tenantName: string): Promise<Session> {
  const r = await request(http).post("/v1/auth/signup")
    .send({ tenantName, name: "Admin", email: `ce-${randomUUID()}@test.axion`, password: PASSWORD }).expect(201);
  const [m] = await owner`SELECT identity_id FROM memberships WHERE tenant_id = ${r.body.tenantId}`;
  return { tenantId: r.body.tenantId, identityId: m!.identity_id, auth: { Authorization: `Bearer ${r.body.token}` } };
}
const get = (s: Session, path: string, status = 200) => request(http).get(`/v1/ai/center${path}`).set(s.auth).expect(status).then((r) => r.body);
const say = (s: Session, message: string) => request(http).post("/v1/ai/assistant/messages").set(s.auth).send({ message }).expect(200);
// Prioridade baixa: a triagem de teste sugere outra, então aprovar muda o chamado.
const ticket = (s: Session, subject: string) => request(http).post("/v1/tickets").set(s.auth).send({ subject, priority: "low" }).expect(201).then((r) => r.body);
const triage = (s: Session, id: string) => request(http).post(`/v1/tickets/${id}/ai/triage`).set(s.auth).expect(201).then((r) => r.body);
const rawRun = (s: Session, v: { provider: string; status: string; error?: string; daysAgo?: number }) => owner`
  INSERT INTO ai_runs (tenant_id, kind, target_type, target_id, provider, model, prompt_version, status, error, input_tokens, output_tokens, created_at)
  VALUES (${s.tenantId}, 'ticket_triage', 'ticket', ${randomUUID()}, ${v.provider}, 'm', 'v', ${v.status}, ${v.error ?? null}, 100, 10, now() - make_interval(days => ${v.daysAgo ?? 0}))`;

beforeAll(async () => {
  const { createApp } = await import("../dist/app.factory.js");
  const mod = await import("../dist/ai/assistant/tools.js");
  ({ SKILLS } = await import("../dist/ai/center/skills.js"));
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
  tools = app.get(mod.AssistantTools, { strict: false });
});
afterAll(async () => { await app?.close(); await owner.end(); });

describe("Central da IA", () => {
  it("toda ferramenta do assistente está no catálogo, com nome nos três idiomas", () => {
    const real = tools.toolbox({ tenantId: randomUUID(), identityId: randomUUID(), role: "admin", ip: null }).specs.map((s) => s.name);
    expect(SKILLS.filter((s) => s.source === "assistant").map((s) => s.key).sort()).toEqual(real.sort());
    for (const l of ["pt-BR", "en", "es"]) {
      const m = JSON.parse(readFileSync(new URL(`../../web/messages/${l}.json`, import.meta.url), "utf8"));
      expect(Object.keys(m.aiCenter.skill).sort()).toEqual(SKILLS.map((s) => s.key).sort());
    }
  });

  it("soma execuções, decisões e uso por habilidade, sem expor a conversa", async () => {
    const A = await signup("Central A");
    const t = await ticket(A, "Nota fiscal rejeitada");
    const { approval } = await triage(A, t.id);
    await request(http).post(`/v1/ai/approvals/${approval.id}/approve`).set(A.auth).send({}).expect(200);
    await triage(A, t.id);
    await say(A, "abrir chamado: segredo da conversa");

    const o = await get(A, "?days=7");
    expect(o).toMatchObject({
      demo: true, days: 7, status: { enabled: true, provider: "mock" }, today: { used: 3 },
      totals: { runs: 3, succeeded: 3, failed: 0, refused: 0, people: 1 }, decisions: { approved: 1, rejected: 0, pending: 1 },
    });
    expect(o.today.limit).toBeNull(); // sem limite por padrão
    expect(o.series).toHaveLength(7);
    expect(o.series.at(-1)).toMatchObject({ runs: 3, unsuccessful: 0 });

    const { items: skills } = await get(A, "/skills?days=7");
    const skill = (k: string) => skills.find((s: { key: string }) => s.key === k);
    expect(skill("ticket_triage")).toMatchObject({ uses: 2, autonomy: "acts", decisions: { approved: 1, rejected: 0 }, managersOnly: false });
    // Padrão da organização é gravar a categoria sozinha (ADR-012); em "só sugerir", a triagem volta a só propor.
    await request(http).patch("/v1/tenant").set(A.auth).send({ aiTriageMode: "suggest" }).expect(200);
    expect((await get(A, "/skills?days=7")).items.find((s: { key: string }) => s.key === "ticket_triage").autonomy).toBe("proposes");
    expect(skill("propose_ticket")).toMatchObject({ uses: 1, decisions: { approved: 0, rejected: 0 } });
    expect(skill("search_tickets")).toMatchObject({ uses: 0, lastUsedAt: null, decisions: null });
    expect(skill("profitability").managersOnly).toBe(true);
    expect(skill("hour_banks").managersOnly).toBe(true);

    const runs = await get(A, "/runs");
    expect(runs.items.map((r: Run) => r.kind)).toEqual(["assistant_chat", "ticket_triage", "ticket_triage"]);
    expect(runs.items[0]).toMatchObject({ tools: ["propose_ticket"], ticket: null, requestedBy: "Admin", approvals: [{ action: "assistant.create_ticket", status: "pending" }] });
    expect(runs.items[2]).toMatchObject({ ticket: { number: 1 }, approvals: [{ status: "approved", decidedBy: "Admin" }] });
    expect(JSON.stringify(runs)).not.toContain("segredo da conversa");

    expect((await get(A, "/runs?skill=propose_ticket")).items).toHaveLength(1);
    expect((await get(A, "/runs?skill=ticket_triage")).items).toHaveLength(2);
    expect((await get(A, "/runs?status=pending")).items).toHaveLength(o.decisions.pending);
    await get(A, "/runs?skill=nao_existe", 400);
    await get(A, "?days=5", 400);
  });

  it("não mistura demonstração com IA real nem dias fora do período", async () => {
    const A = await signup("Central modos");
    await rawRun(A, { provider: "anthropic", status: "succeeded" });
    await rawRun(A, { provider: "mock", status: "failed", error: "api_529" });
    await rawRun(A, { provider: "mock", status: "succeeded", daysAgo: 20 });
    const week = await get(A, "?days=7");
    expect(week.totals).toMatchObject({ runs: 1, failed: 1, inputTokens: 100, outputTokens: 10, avgLatencyMs: null });
    expect(week.errors).toMatchObject([{ error: "api_529", count: 1 }]);
    expect((await get(A, "?days=30")).totals.runs).toBe(2);
    // A lista mostra tudo, com a marca de demonstração em cada linha.
    expect((await get(A, "/runs")).items.map((r: Run) => r.demo).sort()).toEqual([false, true, true]);
  });

  it("mostra o que a IA aplicou sozinha", async () => {
    const A = await signup("Central automática");
    const t = await ticket(A, "Categoria automática");
    const { run } = await triage(A, t.id);
    await triage(A, t.id);
    await owner`INSERT INTO audit_events (tenant_id, actor_type, action, target_type, target_id, metadata)
      VALUES (${A.tenantId}, 'agent', 'ticket.updated', 'ticket', ${t.id}, ${owner.json({ via: "ai_auto", runId: run.id })})`;
    expect((await get(A, "/skills")).items[0]).toMatchObject({ key: "ticket_triage", autoApplied: 1, uses: 2 });
    expect((await get(A, "/runs")).items.map((r: { autoApplied: boolean }) => r.autoApplied)).toEqual([false, true]);
  });

  it("pagina sem repetir nem pular execução", async () => {
    const A = await signup("Central páginas");
    for (let i = 0; i < 35; i++) await rawRun(A, { provider: "mock", status: "succeeded" });
    const p1 = await get(A, "/runs");
    const p2 = await get(A, `/runs?before=${p1.next}`);
    expect([p1.items.length, p2.items.length, p2.next]).toEqual([30, 5, null]);
    expect(new Set([...p1.items, ...p2.items].map((r: Run) => r.id)).size).toBe(35);
  });

  it("isola organizações e recusa quem não é gestor", async () => {
    const A = await signup("Central isolada A"), B = await signup("Central isolada B");
    await triage(A, (await ticket(A, "Só da A")).id);
    expect((await get(B, "")).totals.runs).toBe(0);
    expect((await get(B, "/runs")).items).toEqual([]);
    expect((await get(B, "/skills")).items.every((s: { uses: number }) => s.uses === 0)).toBe(true);
    await owner`UPDATE memberships SET role = 'technician' WHERE tenant_id = ${B.tenantId} AND identity_id = ${B.identityId}`;
    for (const p of ["", "/skills", "/runs"]) await get(B, p, 403);
    await owner`UPDATE memberships SET role = 'manager' WHERE tenant_id = ${B.tenantId} AND identity_id = ${B.identityId}`;
    await get(B, "");
  });
});
