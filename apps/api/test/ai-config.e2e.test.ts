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
    .send({ tenantName, name: "Admin", email: `cf-${randomUUID()}@test.axion`, password: "senha-muito-segura-123" }).expect(201);
  return { tenantId: r.body.tenantId, auth: { Authorization: `Bearer ${r.body.token}` } };
}
const get = (s: Session, path: string, status = 200) => request(http).get(`/v1/ai/center${path}`).set(s.auth).expect(status).then((r) => r.body);
const put = (s: Session, path: string, body: object, status = 200) => request(http).put(`/v1/ai/center/config/${path}`).set(s.auth).send(body).expect(status).then((r) => r.body);
const post = (s: Session, path: string, status = 200) => request(http).post(`/v1/ai/center/config/${path}`).set(s.auth).expect(status).then((r) => r.body);
const preview = (s: Session, module: string) => get(s, `/behavior/preview?module=${module}`);

beforeAll(async () => {
  const { createApp } = await import("../dist/app.factory.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
});
afterAll(async () => { await app?.close(); await owner.end(); });

describe("personalidade e instruções", () => {
  it("módulo sobrepõe o geral, rascunho não vale até publicar, versão volta, sem vazar", async () => {
    const [A, B] = [await signup("Conf A"), await signup("Conf B")];
    expect((await preview(A, "staff")).text).toBe("");
    await put(A, "behavior/global", { tone: "direct", detail: "short", instructions: "Cite o número do chamado." });
    await put(A, "behavior/portal", { tone: "friendly", instructions: "Trate pelo primeiro nome." });
    await put(A, "behavior/type:incident", { instructions: "Pergunte desde quando." });
    const portal = (await preview(A, "portal")).text;
    expect(portal).toContain("Tom: cordial e acolhedor");
    expect(portal).toContain("Detalhe: respostas curtas");
    expect(portal).toContain("Quando for incidente: Pergunte desde quando.");
    expect((await preview(A, "staff")).text).not.toContain("primeiro nome");

    await put(A, "behavior/global?draft=true", { tone: "neutral", instructions: "Rascunho novo." });
    expect((await preview(A, "staff")).text).not.toContain("Rascunho novo.");
    expect((await get(A, "/behavior")).drafts.map((d: { key: string }) => d.key)).toEqual(["global"]);
    await post(A, "behavior/global/versions/2/publish");
    expect((await preview(A, "staff")).text).toContain("Rascunho novo.");
    expect((await get(A, "/behavior")).drafts).toEqual([]);
    await post(A, "behavior/global/versions/1/publish");
    expect((await preview(A, "staff")).text).toContain("Cite o número do chamado.");

    // Rascunho mais velho que uma publicação não passa por cima.
    const draft = await put(A, "behavior/staff?draft=true", { instructions: "velho" });
    await put(A, "behavior/staff", { instructions: "novo" });
    expect((await post(A, `behavior/staff/versions/${draft.version}/publish`, 409)).code).toBe("draft_outdated");

    expect((await preview(B, "staff")).text).toBe("");
    expect(await get(B, "/config/behavior/global/versions")).toEqual([]);
    await post(B, "behavior/global/versions/1/publish", 404);
    await put(A, "behavior/nada", {}, 404);
    await put(A, "behavior/global", { tone: "gritando" }, 400);

    const history = (await get(A, "/governance")).history.map((h: { action: string }) => h.action);
    expect(history).toContain("ai.behavior_published");
    expect(history).toContain("ai.behavior_drafted");
  });
});

describe("habilidades", () => {
  it("desligada sai da conversa e é recusada no servidor; instrução vai junto da ferramenta", async () => {
    const A = await signup("Skill A");
    const ticket = (await request(http).post("/v1/tickets").set(A.auth).send({ subject: "Nota rejeitada", priority: "low" }).expect(201)).body as { id: string };
    await put(A, "skill/ticket_triage", { enabled: false });
    expect((await request(http).post(`/v1/tickets/${ticket.id}/ai/triage`).set(A.auth).expect(409)).body.code).toBe("skill_disabled");
    expect((await get(A, "/skills")).items.find((s: { key: string }) => s.key === "ticket_triage").active).toBe(false);
    await put(A, "skill/ticket_triage", { enabled: true, instructions: "Fiscal é sempre alta." });
    await request(http).post(`/v1/tickets/${ticket.id}/ai/triage`).set(A.auth).expect(201);
    expect((await get(A, "/skill-settings")).items.find((s: { key: string }) => s.key === "ticket_triage")).toMatchObject({ enabled: true, instructions: "Fiscal é sempre alta.", examples: 0 });
    await put(A, "skill/inventada", {}, 404);

    const { applySkills, loadConfig } = await import("../dist/ai/behavior.js");
    const { makeToolbox, tool } = await import("../dist/ai/assistant/toolbox.js");
    const { createDb, withContext } = await import("@axion/db");
    const { z } = await import("zod");
    const { db, close } = createDb(process.env.DATABASE_APP_URL!, { max: 1 });
    await put(A, "skill/search_tickets", { enabled: false });
    await put(A, "skill/get_ticket", { instructions: "Resuma em três linhas." });
    await put(A, "skill/hours_stats", { managersOnly: true });
    const config = await withContext(db, { tenantId: A.tenantId }, (tx) => loadConfig(tx));
    const t = (d: string) => tool({ description: d, schema: z.object({}), run: async () => ({ ok: true }) });
    const box = makeToolbox(() => ({ search_tickets: t("a"), get_ticket: t("b"), hours_stats: t("c") }));
    const tech = applySkills(box, config, "technician");
    expect(tech.specs.map((s) => s.name)).toEqual(["get_ticket"]);
    expect(tech.specs[0]!.description).toContain("Resuma em três linhas.");
    expect((await tech.run("search_tickets", {})).isError).toBe(true);
    expect((await tech.run("hours_stats", {})).isError).toBe(true);
    expect(applySkills(box, config, "manager").specs.map((s) => s.name)).toEqual(["get_ticket", "hours_stats"]);
    await close();
  });

  it("técnico não ajusta nada", async () => {
    const A = await signup("Skill papéis");
    await owner`UPDATE memberships SET role = 'technician' WHERE tenant_id = ${A.tenantId}`;
    await put(A, "skill/get_ticket", { enabled: false }, 403);
    await get(A, "/behavior", 403);
  });
});
