import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";

let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
interface Session { auth: { Authorization: string } }

async function signup(tenantName: string): Promise<Session> {
  const r = await request(http).post("/v1/auth/signup")
    .send({ tenantName, name: "Admin", email: `evo-${randomUUID()}@test.axion`, password: "senha-muito-segura-123" }).expect(201);
  return { auth: { Authorization: `Bearer ${r.body.token}` } };
}
const get = (s: Session, path: string) => request(http).get(`/v1/ai/center${path}`).set(s.auth).expect(200).then((r) => r.body);
const post = (s: Session, path: string, body: object, status = 201) => request(http).post(`/v1${path}`).set(s.auth).send(body).expect(status).then((r) => r.body);
const agent = { name: "Fiscal", instructions: "Peça o XML.", keywords: ["nfe", "rejeição"], modules: ["staff"] };

beforeAll(async () => {
  const { createApp } = await import("../dist/app.factory.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
});
afterAll(async () => { await app?.close(); });

describe("Evolução da IA", () => {
  it("especialista entra só quando o assunto bate, aparece no teste e não vaza", async () => {
    const [A, B] = [await signup("Evo A"), await signup("Evo B")];
    const { id } = await post(A, "/ai/center/agents", agent);
    await post(A, "/ai/center/agents", agent, 409);

    expect((await get(A, `/agents/match?question=${encodeURIComponent("Nota com REJEICAO 539")}`)).agent).toBe("Fiscal");
    expect((await get(A, "/agents/match?question=impressora")).agent).toBeNull();
    expect((await get(A, "/agents/match?question=nfe&module=portal")).agent).toBeNull();
    expect((await get(B, "/agents/match?question=nfe")).agent).toBeNull();
    expect((await get(B, "/agents")).items).toEqual([]);

    await post(A, "/ai/center/lab/runs", { audience: "staff", question: "erro na nfe" });
    expect((await get(A, "/lab/runs")).items[0].trace.applied).toContain("Fiscal");

    await request(http).patch(`/v1/ai/center/agents/${id}`).set(A.auth).send({ active: false }).expect(200);
    expect((await get(A, "/agents/match?question=nfe")).agent).toBeNull();
    await request(http).delete(`/v1/ai/center/agents/${id}`).set(B.auth).expect(404);
    await request(http).delete(`/v1/ai/center/agents/${id}`).set(A.auth).expect(204);
    expect((await get(A, "/governance")).history.map((h: { action: string }) => h.action))
      .toEqual(expect.arrayContaining(["ai.agent_created", "ai.agent_updated", "ai.agent_deleted"]));
  });

  it("lacuna some quando há artigo publicado sobre o assunto", async () => {
    const [A, B] = [await signup("Gap A"), await signup("Gap B")];
    await post(A, "/tickets", { subject: "Impressora fiscal travando" });
    await post(A, "/tickets", { subject: "Backup do HANA falhando" });
    expect(await get(A, "/gaps")).toMatchObject({ total: 2, uncovered: 2, groups: [{ category: null, count: 2 }] });
    expect((await get(B, "/gaps")).total).toBe(0);
    expect((await get(A, "/recommendations")).items.find((i: { key: string }) => i.key === "knowledgeGaps").count).toBe(2);

    const { id } = await post(A, "/kb/articles", { title: "Impressora fiscal travando", solution: "Reinicie o serviço." });
    expect((await get(A, "/gaps")).uncovered).toBe(2);
    await request(http).patch(`/v1/kb/articles/${id}`).set(A.auth).send({ status: "published" }).expect(200);
    const after = await get(A, "/gaps");
    expect(after.uncovered).toBe(1);
    expect(after.groups[0].tickets[0].subject).toBe("Backup do HANA falhando");
  });
});
