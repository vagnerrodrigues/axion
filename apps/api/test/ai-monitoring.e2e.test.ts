import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";

let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
interface Session { auth: { Authorization: string } }

async function signup(tenantName: string): Promise<Session> {
  const r = await request(http).post("/v1/auth/signup")
    .send({ tenantName, name: "Admin", email: `mon-${randomUUID()}@test.axion`, password: "senha-muito-segura-123" }).expect(201);
  return { auth: { Authorization: `Bearer ${r.body.token}` } };
}
const get = (s: Session, path: string) => request(http).get(`/v1/ai/center${path}`).set(s.auth).expect(200).then((r) => r.body);
const decide = (s: Session, body: object, status = 200) => request(http).post("/v1/ai/center/recommendations/decision").set(s.auth).send(body).expect(status).then((r) => r.body);
async function talk(s: Session, message: string) {
  const r = await request(http).post("/v1/ai/assistant/messages").set(s.auth).send({ message }).expect(200);
  const events = r.text.split("\n\n").filter((x) => x.startsWith("data: ")).map((x) => JSON.parse(x.slice(6)));
  return events.at(-1).message as { id: string };
}

beforeAll(async () => {
  const { createApp } = await import("../dist/app.factory.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
});
afterAll(async () => { await app?.close(); });

describe("Acompanhamento da IA", () => {
  it("filtra avaliações, abre o detalhe da execução e não vaza para outra organização", async () => {
    const [A, B] = [await signup("Mon A"), await signup("Mon B")];
    const msg = await talk(A, "quantos chamados estão abertos?");
    await request(http).put(`/v1/ai/assistant/messages/${msg.id}/feedback`).set(A.auth).send({ helped: false, correction: "Contar só os meus." }).expect(200);

    const all = await get(A, "/evaluations");
    expect(all.summary).toEqual({ helped: 0, notHelped: 1, pending: 1 });
    expect(all.items[0]).toMatchObject({ helped: false, correction: "Contar só os meus.", audience: "staff" });
    expect(all.items[0].model).toBeTruthy();
    expect((await get(A, "/evaluations?module=portal")).items).toEqual([]);
    expect((await get(A, "/evaluations?result=helped")).items).toEqual([]);
    expect((await get(A, `/evaluations?model=${encodeURIComponent(all.options.models[0])}&user=${all.options.users[0].id}`)).items).toHaveLength(1);
    expect((await get(B, "/evaluations")).items).toEqual([]);

    const [run] = (await get(A, "/runs")).items;
    const detail = await get(A, `/runs/${run.id}`);
    expect(detail.feedback).toEqual({ helped: false, correction: "Contar só os meus." });
    expect(detail.output).toBeNull();
    expect(detail.events.map((e: { action: string }) => e.action)).toContain("ai.assistant_chat");
    await request(http).get(`/v1/ai/center/runs/${run.id}`).set(B.auth).expect(404);
  });

  it("recomendação: decidir, virar tarefa uma vez só, reabrir e voltar quando piora", async () => {
    const [A, B] = [await signup("Rec A"), await signup("Rec B")];
    const first = async (s: Session, key: string) => (await get(s, "/recommendations")).items.find((i: { key: string }) => i.key === key);
    const none = await first(A, "noKnowledge");
    expect(none.decision).toBeNull();

    await decide(A, { key: none.id, action: "postpone", days: 3 });
    expect((await first(A, "noKnowledge")).decision).toMatchObject({ status: "postponed", by: "Admin" });
    expect((await first(B, "noKnowledge")).decision).toBeNull();

    const { ticket } = await decide(A, { key: none.id, action: "task", title: "Publicar artigos" });
    expect(ticket.number).toBe(1);
    expect((await decide(A, { key: none.id, action: "task", title: "Publicar artigos" })).ticket.id).toBe(ticket.id);
    expect((await first(A, "noKnowledge")).decision).toMatchObject({ status: "task", ticket: { number: 1 } });

    await decide(A, { key: none.id, action: "reopen" });
    expect((await first(A, "noKnowledge")).decision).toBeNull();

    // Nova avaliação negativa depois de recusar: a recomendação volta.
    const rate = async () => request(http).put(`/v1/ai/assistant/messages/${(await talk(A, "quantos chamados?")).id}/feedback`).set(A.auth).send({ helped: false }).expect(200);
    await rate();
    const neg = await first(A, "negativeFeedback");
    await decide(A, { key: neg.id, action: "reject" });
    expect((await first(A, "negativeFeedback")).decision.status).toBe("rejected");
    await rate();
    expect((await first(A, "negativeFeedback")).decision).toBeNull();

    await decide(A, { key: "inexistente:", action: "approve" }, 404);
    const history = (await get(A, "/governance")).history.map((h: { action: string }) => h.action);
    expect(history).toEqual(expect.arrayContaining(["ai.recommendation_task", "ai.recommendation_rejected", "ai.recommendation_reopened"]));
  });
});
