import { randomUUID } from "node:crypto";
import postgres from "postgres";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";

let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
const owner = postgres(process.env.DATABASE_URL!, { max: 1 });

async function signup(tenantName: string) {
  const r = await request(http).post("/v1/auth/signup")
    .send({ tenantName, name: "Admin", email: `ai-${randomUUID()}@test.axion`, password: "senha-muito-segura-123" }).expect(201);
  return { tenantId: r.body.tenantId as string, auth: { Authorization: `Bearer ${r.body.token}` } };
}

beforeAll(async () => {
  const { createApp } = await import("../dist/app.factory.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
});
afterAll(async () => { await app?.close(); await owner.end(); });

describe("IA do chamado (provedor mock)", () => {
  it("triagem propõe, nada muda sem aprovação, e aprovar aplica com auditoria", async () => {
    const A = await signup("IA Prestador");
    const t = await request(http).post("/v1/tickets").set(A.auth)
      .send({ subject: "SAP parado no faturamento", description: "Ninguém consegue emitir nota, urgente", priority: "low" }).expect(201);

    const tri = await request(http).post(`/v1/tickets/${t.body.id}/ai/triage`).set(A.auth).expect(201);
    expect(tri.body.run).toMatchObject({ status: "succeeded", provider: "mock", kind: "ticket_triage" });
    expect(tri.body.run.output.suggestedReply).toContain("SAP parado");
    expect(tri.body.approval).toMatchObject({ status: "pending", payload: { priority: "critical" } });

    // Ainda não mudou nada no chamado.
    const before = await request(http).get(`/v1/tickets/${t.body.id}`).set(A.auth).expect(200);
    expect(before.body.priority).toBe("low");

    const ok = await request(http).post(`/v1/ai/approvals/${tri.body.approval.id}/approve`).set(A.auth).send({}).expect(200);
    expect(ok.body.approval.status).toBe("approved");
    const after = await request(http).get(`/v1/tickets/${t.body.id}`).set(A.auth).expect(200);
    expect(after.body.priority).toBe("critical");
    expect(after.body.aiTriage).toMatchObject({ applied: true });

    // Decisão é única.
    await request(http).post(`/v1/ai/approvals/${tri.body.approval.id}/reject`).set(A.auth).send({}).expect(409);

    const audit = await owner`SELECT action, actor_type FROM audit_events WHERE tenant_id = ${A.tenantId} AND target_id = ${t.body.id} ORDER BY created_at`;
    const actions = audit.map((a) => `${a.actor_type}:${a.action}`);
    expect(actions).toContain("agent:ai.ticket_triage");
    expect(actions).toContain("user:ai.approval.approved");
    expect(actions).toContain("user:ticket.updated");
  });

  it("nova triagem expira a sugestão pendente; rejeitar não muda o chamado", async () => {
    const A = await signup("IA Prestador 2");
    const t = await request(http).post("/v1/tickets").set(A.auth).send({ subject: "Dúvida sobre relatório", priority: "high" }).expect(201);
    const first = await request(http).post(`/v1/tickets/${t.body.id}/ai/triage`).set(A.auth).expect(201);
    const second = await request(http).post(`/v1/tickets/${t.body.id}/ai/triage`).set(A.auth).expect(201);
    const view = await request(http).get(`/v1/tickets/${t.body.id}/ai`).set(A.auth).expect(200);
    expect(view.body.enabled).toBe(true);
    expect(view.body.approvals.find((a: { id: string }) => a.id === first.body.approval.id).status).toBe("expired");
    await request(http).post(`/v1/ai/approvals/${second.body.approval.id}/reject`).set(A.auth).send({ reason: "não é dúvida" }).expect(200);
    const after = await request(http).get(`/v1/tickets/${t.body.id}`).set(A.auth).expect(200);
    expect(after.body.priority).toBe("high");
  });

  it("outro tenant não roda IA nem decide sugestão alheia", async () => {
    const A = await signup("IA A");
    const B = await signup("IA B");
    const t = await request(http).post("/v1/tickets").set(A.auth).send({ subject: "Erro X" }).expect(201);
    const tri = await request(http).post(`/v1/tickets/${t.body.id}/ai/triage`).set(A.auth).expect(201);
    await request(http).post(`/v1/tickets/${t.body.id}/ai/triage`).set(B.auth).expect(404);
    await request(http).post(`/v1/ai/approvals/${tri.body.approval.id}/approve`).set(B.auth).send({}).expect(404);
  });
});
