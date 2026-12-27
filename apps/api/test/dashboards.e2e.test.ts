import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import { createDb, surveys, withContext } from "@axion/db";
import { METRICS, TIME_DIMS } from "../dist/insights/metrics.js";
import { TEMPLATES } from "../dist/insights/templates.js";
import { widgetSchema } from "../dist/insights/dashboards.schemas.js";

let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
type Auth = { Authorization: string };

async function signup(tenantName: string) {
  const r = await request(http).post("/v1/auth/signup")
    .send({ tenantName, name: "Admin", email: `dsh-${randomUUID()}@test.axion`, password: "senha-muito-segura-123" }).expect(201);
  return { Authorization: `Bearer ${r.body.token}` };
}
async function join(admin: Auth, role: string) {
  const email = `dsh-${randomUUID()}@test.axion`, password = "senha-muito-segura-123";
  const inv = await request(http).post("/v1/team/invitations").set(admin).send({ email, role }).expect(201);
  const r = await request(http).post(`/v1/auth/invitations/${inv.body.token}/accept`).send({ name: role, password }).expect(201);
  return { Authorization: `Bearer ${r.body.token}` };
}
const data = (auth: Auth, q: Record<string, string>) => request(http).get("/v1/dashboards/data").query(q).set(auth);

beforeAll(async () => {
  const { createApp } = await import("../dist/app.factory.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
});
afterAll(async () => app?.close());

describe("Indicadores e painéis", () => {
  it("os modelos prontos são válidos", () => {
    for (const t of TEMPLATES) for (const w of t.widgets) expect(widgetSchema.safeParse(w).error, `${t.key}/${w.id}`).toBeUndefined();
  });

  it("todo indicador responde em todo agrupamento, com filtros, sem vazar entre organizações", async () => {
    const A = await signup("Painel A"), B = await signup("Painel B");
    const client = await request(http).post("/v1/clients").set(A).send({ name: "Cliente Um" }).expect(201);
    const t = await request(http).post("/v1/tickets").set(A).send({ subject: "Um", clientOrgId: client.body.id, priority: "high" }).expect(201);
    await request(http).post(`/v1/tickets/${t.body.id}/assume`).set(A).expect(200);
    await request(http).post(`/v1/tickets/${t.body.id}/time-entries`).set(A).send({ minutes: 90 }).expect(201);
    await request(http).post("/v1/tickets").set(A).send({ subject: "Dois" }).expect(201);

    for (const m of METRICS) {
      for (const groupBy of [undefined, ...m.dims]) {
        const q = { metric: m.key, ...(groupBy ? { groupBy } : {}), teamId: randomUUID(), clientId: randomUUID(), typeId: randomUUID(), priority: "low", assigneeId: randomUUID() };
        await data(A, q).expect(200);
        const r = await data(A, { metric: m.key, ...(groupBy ? { groupBy } : {}) }).expect(200);
        if (groupBy && (TIME_DIMS as readonly string[]).includes(groupBy) && r.body.available) expect(r.body.rows.length, m.key).toBeGreaterThan(0);
      }
      await data(A, { metric: m.key, period: "prev_month" }).expect(200);
      await data(A, { metric: m.key, period: "custom", from: "2026-01-01", to: "2026-03-01" }).expect(200);
    }

    expect((await data(A, { metric: "opened" }).expect(200)).body).toMatchObject({ total: 2, previous: 0 });
    expect((await data(A, { metric: "backlog", groupBy: "day", period: "7d" }).expect(200)).body.rows.at(-1).value).toBe(2);
    expect((await data(A, { metric: "hours" }).expect(200)).body.total).toBe(1.5);
    const byClient = await data(A, { metric: "opened", groupBy: "client" }).expect(200);
    expect(byClient.body.rows).toContainEqual(expect.objectContaining({ label: "Cliente Um", value: 1 }));
    expect((await data(A, { metric: "opened", clientId: client.body.id }).expect(200)).body.total).toBe(1);
    expect((await data(B, { metric: "opened" }).expect(200)).body.total).toBe(0);
    expect((await data(B, { metric: "hours", groupBy: "assignee" }).expect(200)).body.rows).toEqual([]);
    await data(A, { metric: "opened", period: "custom" }).expect(400);
    await data(A, { metric: "nada" }).expect(400);
    await data(A, { metric: "ai_runs", groupBy: "client" }).expect(400);
  });

  it("salva, compartilha, duplica e define padrão, respeitando o papel", async () => {
    const admin = await signup("Painel C"), other = await signup("Painel D");
    const tech = await join(admin, "technician");
    const t = await request(http).post("/v1/tickets").set(admin).send({ subject: "De outro" }).expect(201);
    await request(http).post(`/v1/tickets/${t.body.id}/assume`).set(admin).expect(200);

    // Técnico: só o que é dele; IA e NPS não.
    expect((await data(tech, { metric: "opened" }).expect(200)).body.total).toBe(0);
    await data(tech, { metric: "ai_runs" }).expect(403);
    await data(tech, { metric: "nps" }).expect(403);
    const first = await request(http).get("/v1/dashboards").set(tech).expect(200);
    expect(first.body.defaultId).toBe("builtin:mine");
    expect(first.body.items.map((i: { id: string }) => i.id)).toEqual(["builtin:mine"]);

    const body = { name: "Operação", widgets: [{ id: "a", type: "number", metric: "opened", width: 1 }, { id: "b", type: "number", metric: "ai_runs", width: 1 }], filters: { period: "7d" } };
    const d = await request(http).post("/v1/dashboards").set(admin).send(body).expect(201);
    await request(http).post("/v1/dashboards").set(admin).send({ ...body, widgets: [{ id: "a", type: "line", metric: "opened", groupBy: "client", width: 1 }] }).expect(400);
    await request(http).get(`/v1/dashboards/${d.body.id}`).set(tech).expect(404);
    await request(http).get(`/v1/dashboards/${d.body.id}`).set(other).expect(404);
    await request(http).put(`/v1/dashboards/${d.body.id}`).set(other).send(body).expect(404);

    await request(http).put(`/v1/dashboards/${d.body.id}`).set(admin).send({ ...body, visibility: "shared", roles: ["technician"] }).expect(200);
    const seen = await request(http).get(`/v1/dashboards/${d.body.id}`).set(tech).expect(200);
    expect(seen.body).toMatchObject({ canEdit: false, mine: false });
    await request(http).put(`/v1/dashboards/${d.body.id}`).set(tech).send(body).expect(403);
    await request(http).delete(`/v1/dashboards/${d.body.id}`).set(tech).expect(403);
    await request(http).put(`/v1/dashboards/${d.body.id}/default`).set(tech).send({ roles: ["technician"] }).expect(403);
    await request(http).put(`/v1/dashboards/${d.body.id}/default`).set(admin).send({ roles: ["technician"] }).expect(200);
    expect((await request(http).get("/v1/dashboards").set(tech).expect(200)).body.defaultId).toBe(d.body.id);

    const copy = await request(http).post(`/v1/dashboards/${d.body.id}/duplicate`).set(tech).send({ name: "Minha cópia" }).expect(201);
    expect(copy.body).toMatchObject({ mine: true, visibility: "private" });
    expect(copy.body.widgets).toHaveLength(1); // o de IA não vai para o técnico
    await request(http).get(`/v1/dashboards/${copy.body.id}`).set(admin).expect(404); // privado é privado
    await request(http).put(`/v1/dashboards/${copy.body.id}`).set(tech).send({ ...body, widgets: [], visibility: "org" }).expect(403);
    await request(http).post("/v1/dashboards/builtin:operations/duplicate").set(tech).send({ name: "x" }).expect(404);
    await request(http).post("/v1/dashboards/builtin:operations/duplicate").set(admin).send({ name: "Cópia" }).expect(201);
    await request(http).delete(`/v1/dashboards/${d.body.id}`).set(admin).expect(204);
    expect((await request(http).get("/v1/dashboards").set(tech).expect(200)).body.defaultId).toBe("builtin:mine");
  });

  it("NPS sai das pesquisas respondidas", async () => {
    const A = await signup("Painel NPS");
    const tenantId = (await request(http).get("/v1/auth/me").set(A).expect(200)).body.tenant.id as string;
    const { db, close } = createDb(process.env.DATABASE_APP_URL!, { max: 1 });
    const survey = (score: number | null) => ({
      tenantId, kind: "nps" as const, score, tokenHash: randomUUID(), expiresAt: new Date(Date.now() + 86_400_000),
      answeredAt: score == null ? null : new Date(), answeredVia: score == null ? null : ("link" as const),
    });
    await withContext(db, { tenantId }, (tx) => tx.insert(surveys).values([survey(10), survey(9), survey(8), survey(2), survey(null)]));
    await close();
    const r = await data(A, { metric: "nps" }).expect(200);
    expect(r.body).toMatchObject({ available: true, total: 25, n: 4 });
    expect((await data(A, { metric: "nps", groupBy: "month" }).expect(200)).body.rows.at(-1).value).toBe(25);
  });
});
