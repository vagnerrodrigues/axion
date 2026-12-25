import { createHmac, randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import postgres from "postgres";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { INestApplication } from "@nestjs/common";
import { buildBpmn, type BuildFlow, type BuildNode } from "@axion/flow";
import { isPublicAddress } from "../dist/flow/safe-fetch.js";

let app: INestApplication;
let server: ReturnType<INestApplication["getHttpServer"]>;
let worker: { runOnce(): Promise<number>; sweep(): Promise<void> };
const owner = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });

type Auth = { Authorization: string };
interface Org { tenantId: string; auth: Auth; id: string }
async function signup(name: string): Promise<Org> {
  const r = await request(server).post("/v1/auth/signup").send({ tenantName: name, name: "Admin", email: `fl-${randomUUID()}@test.axion`, password: "senha-muito-segura-123" }).expect(201);
  const auth = { Authorization: `Bearer ${r.body.token}` };
  return { tenantId: r.body.tenantId, auth, id: (await request(server).get("/v1/auth/me").set(auth).expect(200)).body.identity.id };
}
async function member(o: Org, role: string) {
  const inv = await request(server).post("/v1/team/invitations").set(o.auth).send({ email: `m-${randomUUID()}@test.axion`, role }).expect(201);
  const r = await request(server).post(`/v1/auth/invitations/${inv.body.token}/accept`).send({ name: `Pessoa ${role}`, password: "outra-senha-segura-123" });
  expect([200, 201]).toContain(r.status);
  const auth = { Authorization: `Bearer ${r.body.token}` };
  return { auth, id: (await request(server).get("/v1/auth/me").set(auth).expect(200)).body.identity.id as string };
}
const get = async (a: Auth, path: string) => (await request(server).get(`/v1/${path}`).set(a).expect(200)).body;
const post = (a: Auth, path: string, body: object = {}) => request(server).post(`/v1/${path}`).set(a).send(body);
const drain = async () => { for (let i = 0; i < 50 && (await worker.runOnce()); i++); };
/** Adianta o relógio de tudo que espera nesta organização. */
const elapse = (o: Org) => owner`UPDATE flow_jobs SET run_after = now() WHERE tenant_id = ${o.tenantId} AND run_after IS NOT NULL AND status IN ('queued', 'waiting')`;

async function publish(o: Org, body: object) {
  const f = (await post(o.auth, "flows", body).expect(201)).body;
  const p = await post(o.auth, `flows/${f.id}/publish`, { rev: f.rev });
  expect(p.body, JSON.stringify(p.body)).toMatchObject({ status: "active", version: 1 });
  return f.id as string;
}
const draw = (nodes: BuildNode[], flows: BuildFlow[], name = "Teste") => ({ name, xml: buildBpmn({ id: "p", name, nodes, flows }) });
/** Início → uma ação → fim. */
const oneAction = (trigger: BuildNode["trigger"], config: object, action: BuildNode["action"], ac: object, name?: string) => draw([
  { id: "S", kind: "start", at: [0, 0], trigger, config: config as Record<string, unknown> },
  { id: "A", kind: "action", at: [1, 0], action, config: ac as Record<string, unknown>, name: "Ação" }, { id: "E", kind: "end", at: [2, 0] },
], [{ from: "S", to: "A" }, { from: "A", to: "E" }], name);
const open = async (o: { auth: Auth }, body: object = {}) => (await post(o.auth, "tickets", { subject: "Chamado", ...body }).expect(201)).body as { id: string; number: number; version: number };
/** Sem responsável a equipe não mexe no chamado (ADR-032). Direto no banco, para a atribuição não virar mais um evento do fluxo. */
const patch = async (o: Org, id: string, body: object) => {
  await owner`UPDATE tickets SET assignee_id = (SELECT identity_id FROM memberships WHERE tenant_id = ${o.tenantId} AND role = 'admin') WHERE id = ${id} AND assignee_id IS NULL`;
  const { version } = await get(o.auth, `tickets/${id}`);
  return request(server).patch(`/v1/tickets/${id}`).set(o.auth).send({ version, ...body }).expect(200);
};
const runs = async (o: Org, q: string) => (await get(o.auth, `flows/instances?${q}`)).items as { id: string; status: string; error: string | null; waitingOn: { kind: string }[] | null }[];

beforeAll(async () => {
  const { createApp } = await import("../dist/app.factory.js");
  const { FlowWorker } = await import("../dist/flow/flow.worker.js");
  app = await createApp();
  await app.init();
  server = app.getHttpServer();
  worker = app.get(FlowWorker, { strict: false });
});
beforeEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await owner`DELETE FROM flow_events`; await owner`UPDATE flow_jobs SET run_after = NULL WHERE run_after IS NOT NULL`; });
afterAll(async () => { await app?.close(); await owner.end(); });

describe("definição e publicação", () => {
  it("nasce de modelo no idioma pedido, valida, versiona, pausa, restaura e arquiva", async () => {
    const A = await signup("Flow def");
    const tpl = (await get(A.auth, "flows/templates?locale=es")) as { key: string; name: string }[];
    expect(tpl.find((t) => t.key === "sla_escalation")!.name).toBe("Escalamiento de SLA");
    const f = (await post(A.auth, "flows", { template: "critical_alert", locale: "en" }).expect(201)).body;
    expect(f).toMatchObject({ name: "Critical ticket alert", status: "draft", rev: 1 });
    await post(A.auth, `flows/${f.id}/resume`).expect(409);

    const broken = await request(server).patch(`/v1/flows/${f.id}`).set(A.auth).send({ rev: 1, xml: oneAction("ticket.created", {}, "ticket.assign", { mode: "person", assigneeId: randomUUID() }).xml }).expect(200);
    expect(broken.body.issues).toEqual([{ code: "unknown_reference", nodeId: "A", detail: "member" }]);
    expect((await post(A.auth, `flows/${f.id}/publish`, { rev: 2 }).expect(422)).body).toMatchObject({ code: "flow_invalid" });
    await request(server).patch(`/v1/flows/${f.id}`).set(A.auth).send({ rev: 1, name: "x" }).expect(409);

    const good = oneAction("ticket.created", {}, "ticket.update", { priority: "high" }).xml;
    await request(server).patch(`/v1/flows/${f.id}`).set(A.auth).send({ rev: 2, xml: good }).expect(200);
    await post(A.auth, `flows/${f.id}/publish`, { rev: 3 }).expect(200);
    await request(server).patch(`/v1/flows/${f.id}`).set(A.auth).send({ rev: 4, xml: oneAction("ticket.created", {}, "ticket.update", { priority: "low" }).xml }).expect(200);
    expect(await get(A.auth, `flows/${f.id}`)).toMatchObject({ version: 1, hasUnpublishedChanges: true });
    await post(A.auth, `flows/${f.id}/versions/1/restore`).expect(200);
    expect(await get(A.auth, `flows/${f.id}`)).toMatchObject({ hasUnpublishedChanges: false, draftXml: good });

    await post(A.auth, `flows/${f.id}/pause`).expect(200);
    const t = await open(A);
    await drain();
    expect(await runs(A, `ticketId=${t.id}`)).toEqual([]);
    await request(server).delete(`/v1/flows/${f.id}`).set(A.auth).expect(200);
    expect(await get(A.auth, "flows")).toEqual([]);
    const audit = (await owner`SELECT action FROM audit_events WHERE tenant_id = ${A.tenantId} AND target_type = 'flow' ORDER BY id`).map((r) => r.action);
    expect(audit).toEqual(["flow.created", "flow.updated", "flow.updated", "flow.published", "flow.updated", "flow.restored", "flow.paused", "flow.archived"]);
  });

  it("técnico acompanha mas não desenha; outra organização não vê; módulo desligado bloqueia", async () => {
    const A = await signup("Flow papel A"), B = await signup("Flow papel B");
    const tech = await member(A, "technician");
    const id = await publish(A, { template: "blank" });
    expect(await get(tech.auth, "flows")).toHaveLength(1);
    await post(tech.auth, "flows", { template: "blank" }).expect(403);
    await post(tech.auth, `flows/${id}/pause`).expect(403);
    await request(server).get("/v1/webhook-endpoints").set(tech.auth).expect(403);
    await request(server).get(`/v1/flows/${id}`).set(B.auth).expect(404);
    await post(B.auth, `flows/${id}/publish`, { rev: 1 }).expect(404);
    await owner`UPDATE tenants SET modules = '{"flow": false}' WHERE id = ${A.tenantId}`;
    expect((await request(server).get("/v1/flows").set(A.auth).expect(403)).body.code).toBe("module_disabled");
    const t = await open(A);
    await drain();
    expect((await owner`SELECT count(*)::int AS n FROM flow_instances WHERE ticket_id = ${t.id}`)[0]!.n).toBe(0);
  });
});

describe("gatilhos e ações do Desk", () => {
  it("chamado crítico: avisa, cria tarefa com SLA, atrasa, escala para a gestão e conclui", async () => {
    const A = await signup("Flow crítico");
    const coord = await member(A, "coordinator");
    const tech = await member(A, "technician");
    await publish(A, { template: "critical_alert" });
    const low = await open(A, { priority: "low" });
    const t = await open(A, { priority: "critical", subject: "Servidor caiu" });
    await drain();
    expect(await runs(A, `ticketId=${low.id}`)).toEqual([]);
    const inbox = await get(coord.auth, "notifications");
    expect(inbox.unread).toBe(2);
    expect(inbox.items.map((i: { kind: string }) => i.kind).sort()).toEqual(["flow.notify", "flow.task"]);
    expect(inbox.items.find((i: { kind: string }) => i.kind === "flow.notify")).toMatchObject({ title: `Chamado crítico #${t.number}`, body: "Servidor caiu", link: `/tickets/${t.id}` });

    const [task] = await get(coord.auth, "flows/tasks");
    expect(task).toMatchObject({ name: "Assumir o atendimento", assigneeRole: "coordinator", ticketNumber: t.number, canComplete: true });
    expect(new Date(task.dueAt).getTime() - Date.now()).toBeLessThan(15 * 60_000 + 1000);
    expect(await get(tech.auth, "flows/tasks")).toEqual([]);
    await post(tech.auth, `flows/tasks/${task.id}/complete`).expect(403);

    await owner`UPDATE flow_jobs SET due_at = now() - interval '1 minute' WHERE id = ${task.id}`;
    await worker.sweep(); await worker.sweep();
    const [late] = await get(A.auth, "flows/tasks");
    expect(late).toMatchObject({ assigneeRole: "manager", overdueAt: expect.any(String) });
    expect((await get(A.auth, "notifications")).items.filter((i: { kind: string }) => i.kind === "flow.task_overdue")).toHaveLength(1);
    await post(coord.auth, `flows/tasks/${task.id}/complete`).expect(403); // escalada: agora é da gestão

    await post(A.auth, `flows/tasks/${task.id}/complete`, { comment: "assumi" }).expect(200);
    await post(A.auth, `flows/tasks/${task.id}/complete`).expect(409);
    const [run] = await runs(A, `ticketId=${t.id}`);
    expect(run!.status).toBe("completed");
    const full = await get(A.auth, `flows/instances/${run!.id}`);
    expect(full.steps.map((s: { nodeId: string; event: string }) => `${s.nodeId}:${s.event}`)).toEqual(
      ["Start:entered", "Alert:entered", "Alert:completed", "Own:entered", "Own:overdue", "Own:completed", "End:entered"]);
    const hist = (await get(A.auth, `tickets/${t.id}/history`)).map((h: { action: string }) => h.action);
    expect(hist).toEqual(expect.arrayContaining(["flow.started", "flow.task_overdue", "flow.task_completed"]));
    await post(coord.auth, "notifications/read").expect(204);
    expect((await get(coord.auth, "notifications")).unread).toBe(0);
    expect((await get(A.auth, "notifications")).unread).toBeGreaterThan(0);
  });

  it("altera o chamado uma vez só, como sistema, e não se redispara", async () => {
    const A = await signup("Flow update");
    await publish(A, oneAction("ticket.updated", { fields: ["priority"] }, "ticket.update", { priority: "critical", addTags: ["vip"] }));
    const t = await open(A, { tags: ["a"] });
    await patch(A, t.id, { priority: "high" });
    await drain();
    expect(await get(A.auth, `tickets/${t.id}`)).toMatchObject({ priority: "critical", tags: ["a", "vip"] });
    expect(await runs(A, `ticketId=${t.id}`)).toHaveLength(1);
    const h = (await get(A.auth, `tickets/${t.id}/history`)).find((e: { action: string; actorType: string }) => e.action === "ticket.updated" && e.actorType === "system");
    expect(h.metadata).toMatchObject({ via: "flow", flowName: "Teste" });
  });

  it("dois fluxos que se respondem param no limite da cadeia", async () => {
    const A = await signup("Flow pingue-pongue");
    await publish(A, oneAction("ticket.status_changed", { to: ["open"] }, "ticket.update", { status: "on_hold" }, "Ping"));
    await publish(A, oneAction("ticket.status_changed", { to: ["on_hold"] }, "ticket.update", { status: "open" }, "Pong"));
    const t = await open(A);
    await patch(A, t.id, { status: "open" });
    await drain();
    expect(await runs(A, `ticketId=${t.id}`)).toHaveLength(5);
    expect((await owner`SELECT error FROM flow_events WHERE tenant_id = ${A.tenantId} AND error IS NOT NULL`).map((r) => r.error)).toEqual(["chain_limit"]);
  });

  it("distribui para quem da equipe tem menos chamados; equipe vazia falha com motivo e dá para retomar", async () => {
    const A = await signup("Flow equipe");
    const p1 = await member(A, "technician"), p2 = await member(A, "technician");
    const team = (await post(A.auth, "teams", { name: "N1" }).expect(201)).body.id as string;
    await publish(A, oneAction("ticket.created", {}, "ticket.assign", { mode: "least_busy", teamId: team }));
    const t0 = await open(A);
    await drain();
    const [bad] = await runs(A, `ticketId=${t0.id}`);
    expect(bad).toMatchObject({ status: "failed", error: "team_empty" });
    expect((await get(A.auth, "notifications")).items[0]).toMatchObject({ kind: "flow.failed", link: `/flows/runs/${bad!.id}` });

    for (const p of [p1, p2]) await owner`INSERT INTO team_members (tenant_id, team_id, identity_id) VALUES (${A.tenantId}, ${team}, ${p.id})`;
    await post(A.auth, `flows/instances/${bad!.id}/retry`).expect(200);
    await drain();
    expect((await runs(A, `ticketId=${t0.id}`))[0]!.status).toBe("completed");
    const t1 = await open(A);
    await drain();
    const who = [(await get(A.auth, `tickets/${t0.id}`)).assigneeId, (await get(A.auth, `tickets/${t1.id}`)).assigneeId];
    expect(who.sort()).toEqual([p1.id, p2.id].sort());
    await post(A.auth, `flows/instances/${bad!.id}/retry`).expect(409);
  });
});

describe("esperas e SLA", () => {
  const waitFlow = { template: "customer_silence" };
  it("cliente sem resposta: lembra, espera de novo e a decisão da pessoa resolve o chamado", async () => {
    const A = await signup("Flow silêncio");
    await publish(A, waitFlow);
    const t = await open(A);
    await patch(A, t.id, { status: "pending_customer", assigneeId: A.id });
    await drain();
    expect((await runs(A, `ticketId=${t.id}`))[0]!.waitingOn).toMatchObject([{ kind: "message" }]);
    await elapse(A); await drain(); // 3 dias
    const d = await get(A.auth, `tickets/${t.id}`);
    expect(d.messages).toMatchObject([{ authorType: "system", visibility: "public" }]);
    await elapse(A); await drain(); // mais 2
    const [task] = await get(A.auth, "flows/tasks");
    expect(task.outcomes.map((o: { key: string }) => o.key)).toEqual(["close", "keep"]);
    expect((await post(A.auth, `flows/tasks/${task.id}/complete`, { outcome: "talvez" }).expect(400)).body.code).toBe("invalid_outcome");
    await post(A.auth, `flows/tasks/${task.id}/complete`, { outcome: "close" }).expect(200);
    await drain();
    expect(await get(A.auth, `tickets/${t.id}`)).toMatchObject({ status: "resolved", tags: ["sem-retorno"] });
  });

  it("resposta do cliente encerra a espera sem lembrete; resposta da equipe não conta", async () => {
    const A = await signup("Flow respondeu");
    await publish(A, waitFlow);
    const t = await open(A);
    await patch(A, t.id, { status: "pending_customer" });
    await drain();
    await post(A.auth, `tickets/${t.id}/messages`, { body: "nota da equipe" }).expect(201);
    await drain();
    expect((await runs(A, `ticketId=${t.id}`))[0]!.status).toBe("running");
    await owner`INSERT INTO ticket_messages (tenant_id, ticket_id, author_type, body) VALUES (${A.tenantId}, ${t.id}, 'contact', 'voltei')`;
    await drain();
    const [r] = await runs(A, `ticketId=${t.id}`);
    expect(r!.status).toBe("completed");
    const full = await get(A.auth, `flows/instances/${r!.id}`);
    expect(full.steps.at(-1).nodeId).toBe("EndReply");
  });

  it("fechamento automático: fecha o resolvido depois do prazo, só do cliente escolhido, e não fecha o que foi reaberto", async () => {
    const A = await signup("Flow fechamento");
    const client = async (name: string) => (await post(A.auth, "clients", { name }).expect(201)).body.id as string;
    const [sul, norte] = [await client("Sul"), await client("Norte")];
    const { xml } = (await get(A.auth, "flows/templates?locale=pt-BR")).find((t: { key: string }) => t.key === "auto_close");
    await publish(A, { name: "Fechar Sul", xml: xml.replace("&quot;to&quot;", `&quot;filter&quot;:{&quot;clientOrgId&quot;:[&quot;${sul}&quot;]},&quot;to&quot;`) });
    const [stays, reopened, other] = [await open(A, { clientOrgId: sul }), await open(A, { clientOrgId: sul }), await open(A, { clientOrgId: norte })];
    for (const t of [stays, reopened, other]) await patch(A, t.id, { status: "resolved" });
    await drain();
    expect(await runs(A, `ticketId=${other.id}`)).toHaveLength(0);
    await patch(A, reopened.id, { status: "open" });
    await drain();
    expect((await runs(A, `ticketId=${reopened.id}`))[0]!.status).toBe("completed");
    // resolvido de novo: conta um prazo novo
    await patch(A, reopened.id, { status: "resolved" });
    await drain();
    expect((await runs(A, `ticketId=${reopened.id}`)).map((r) => r.status).sort()).toEqual(["completed", "running"]);
    await patch(A, reopened.id, { status: "open" });
    await elapse(A); await drain();
    const status = async (t: { id: string }) => (await get(A.auth, `tickets/${t.id}`)).status;
    expect([await status(stays), await status(reopened), await status(other)]).toEqual(["closed", "open", "resolved"]);
    expect((await get(A.auth, `tickets/${stays.id}`)).closedAt).toEqual(expect.any(String));
    expect((await get(A.auth, `tickets/${stays.id}/history`))[0]).toMatchObject({ actorType: "system", metadata: { via: "flow", flowName: "Fechar Sul", changes: { status: { from: "resolved", to: "closed" } } } });
  });

  it("SLA perto do prazo inicia o escalonamento uma vez; estourou, sobe a prioridade e pede contato", async () => {
    const A = await signup("Flow SLA");
    const id = await publish(A, { template: "sla_escalation" });
    const t = await open(A, { priority: "medium" });
    await owner`UPDATE tickets SET resolution_due_at = now() + interval '50 minutes' WHERE id = ${t.id}`;
    await worker.sweep(); await worker.sweep(); await drain();
    expect(await runs(A, `flowId=${id}`)).toHaveLength(1);
    await elapse(A); await drain();
    expect(await get(A.auth, `tickets/${t.id}`)).toMatchObject({ priority: "critical", tags: ["sla"] });
    const [task] = await get(A.auth, "flows/tasks");
    expect(task.name).toBe("Falar com o cliente");
  });

  it("paralelo só segue quando os dois ramos terminam, e reabre se a conferência reprovar", async () => {
    const A = await signup("Flow paralelo");
    await publish(A, { template: "resolution_check" });
    const t = await open(A, { priority: "high" });
    await patch(A, t.id, { status: "resolved" });
    await drain();
    const [task] = await get(A.auth, "flows/tasks");
    await post(A.auth, `flows/tasks/${task.id}/complete`, { outcome: "reopen", comment: "faltou testar" }).expect(200);
    await drain();
    expect(await get(A.auth, `tickets/${t.id}`)).toMatchObject({ status: "open", resolvedAt: null });
    expect((await runs(A, `ticketId=${t.id}`))[0]!.status).toBe("completed");
  });
});

describe("IA com aprovação humana", () => {
  const pending = async (o: Org, ticketId: string) => (await get(o.auth, `tickets/${ticketId}/ai`)).flowProposals.find((a: { status: string }) => a.status === "pending");
  it("nada muda até aprovar; quem aprova revisa o texto e assina a resposta", async () => {
    const A = await signup("Flow IA");
    await publish(A, { template: "ai_first_reply" });
    const t = await open(A, { subject: "ERP parado", priority: "low" });
    await drain();
    const ap = await pending(A, t.id);
    expect(ap).toMatchObject({ action: "flow.apply", payload: { changes: { priority: "critical" }, reply: expect.stringContaining("ERP parado") } });
    expect(await get(A.auth, `tickets/${t.id}`)).toMatchObject({ priority: "low", messages: [] });
    expect((await runs(A, `ticketId=${t.id}`))[0]!.waitingOn).toMatchObject([{ kind: "approval" }]);

    // A triagem pedida à mão não derruba a proposta do fluxo.
    await post(A.auth, `tickets/${t.id}/ai/triage`).expect(201);
    expect((await pending(A, t.id)).id).toBe(ap.id);

    await post(A.auth, `ai/approvals/${ap.id}/approve`, { reply: "Texto revisado" }).expect(200);
    await drain();
    const d = await get(A.auth, `tickets/${t.id}`);
    expect(d).toMatchObject({ priority: "critical", messages: [{ body: "Texto revisado", authorType: "user", authorName: "Admin" }] });
    expect(d.firstRespondedAt).not.toBeNull();
    const [run] = await runs(A, `ticketId=${t.id}`);
    expect(run!.status).toBe("completed");
    const { steps } = await get(A.auth, `flows/instances/${run!.id}`);
    expect(steps.find((x: { detail: { decision?: string } | null }) => x.detail?.decision)).toMatchObject({ detail: { decision: "approved" }, actorName: "Admin" });
  });

  it("rejeitar segue pelo caminho manual; cancelar a execução expira a proposta", async () => {
    const A = await signup("Flow IA não");
    await publish(A, { template: "ai_first_reply" });
    const t = await open(A, { subject: "ERP parado" });
    const u = await open(A, { subject: "Outro parado" });
    await drain();
    await post(A.auth, `ai/approvals/${(await pending(A, t.id)).id}/reject`, { reason: "tom errado" }).expect(200);
    await drain();
    expect((await get(A.auth, `flows/tasks?scope=all&ticketId=${t.id}`))[0].name).toBe("Responder à mão");
    expect((await get(A.auth, `tickets/${t.id}`)).messages).toEqual([]);

    const ap = await pending(A, u.id);
    const [run] = await runs(A, `ticketId=${u.id}`);
    await post(A.auth, `flows/instances/${run!.id}/cancel`).expect(200);
    await post(A.auth, `ai/approvals/${ap.id}/approve`).expect(409);
    await drain();
    expect((await runs(A, `ticketId=${u.id}`))[0]!.status).toBe("cancelled");
  });

  it("modelo de IA fora do ar: a etapa espera e segue sozinha quando ele volta", async () => {
    const A = await signup("Fluxo IA fora");
    const { AiGateway } = await import("../dist/ai/ai.gateway.js");
    const { AiService } = await import("../dist/ai/ai.service.js");
    const gateway = (app.get(AiService, { strict: false }) as unknown as { gateway: InstanceType<typeof AiGateway> }).gateway;
    const down = vi.spyOn(gateway, "available").mockResolvedValue(false);
    try {
      await publish(A, { template: "ai_first_reply" });
      const t = await open(A);
      await drain();
      expect((await runs(A, `ticketId=${t.id}`))[0]).toMatchObject({ status: "running", error: null });
      const [job] = await owner`SELECT status, attempts, run_after > now() AS later FROM flow_jobs WHERE tenant_id = ${A.tenantId}`;
      expect(job).toMatchObject({ status: "queued", attempts: 0, later: true });
      down.mockRestore();
      await elapse(A); await drain();
      const [after] = await owner`SELECT kind, status FROM flow_jobs WHERE tenant_id = ${A.tenantId}`;
      expect(after).toMatchObject({ kind: "approval", status: "waiting" });
    } finally { down.mockRestore(); }
  });

  it("limite diário da IA para a execução com o motivo", async () => {
    const A = await signup("Flow IA cota");
    await owner`UPDATE tenants SET ai_daily_runs = 0 WHERE id = ${A.tenantId}`.catch(() => owner`UPDATE tenants SET modules = '{"ai": false}' WHERE id = ${A.tenantId}`);
    await publish(A, { template: "ai_first_reply" });
    const t = await open(A);
    await drain();
    expect(["ai_quota", "module_disabled"]).toContain((await runs(A, `ticketId=${t.id}`))[0]!.error);
  });
});

describe("webhook de saída", () => {
  const hits: { headers: http.IncomingHttpHeaders; body: string }[] = [];
  let status = 200;
  const target = http.createServer((req, res) => {
    let body = ""; req.on("data", (c) => (body += c)); req.on("end", () => { hits.push({ headers: req.headers, body }); res.writeHead(status, { "Content-Type": "application/json" }).end('{"id":"ERP-9"}'); });
  });
  beforeAll(() => new Promise<void>((r) => { target.listen(0, "127.0.0.1", r); }));
  afterAll(() => { target.close(); });

  it("assina, tenta de novo com o mesmo id e guarda a resposta para as condições", async () => {
    vi.stubEnv("WEBHOOK_ALLOW_PRIVATE", "on");
    const A = await signup("Flow hook");
    const ep = (await post(A.auth, "webhook-endpoints", { name: "ERP", url: `http://127.0.0.1:${(target.address() as AddressInfo).port}/in` }).expect(201)).body;
    expect(ep.secret).toMatch(/^whsec_/);
    expect(JSON.stringify(await get(A.auth, "webhook-endpoints"))).not.toContain("secret");
    const flowId = await publish(A, oneAction("ticket.created", {}, "webhook", { endpointId: ep.id }));
    expect((await request(server).delete(`/v1/webhook-endpoints/${ep.id}`).set(A.auth).expect(409)).body.code).toBe("endpoint_in_use");
    status = 503;
    const t = await open(A);
    await drain();
    expect((await runs(A, `flowId=${flowId}`))[0]!.status).toBe("running");
    status = 200;
    await elapse(A); await drain();
    const [run] = await runs(A, `flowId=${flowId}`);
    expect(run!.status).toBe("completed");
    expect(hits).toHaveLength(2);
    expect(hits[0]!.headers["x-axion-delivery"]).toBe(hits[1]!.headers["x-axion-delivery"]);
    const [, ts, sig] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(String(hits[1]!.headers["x-axion-signature"]))!;
    expect(createHmac("sha256", ep.secret).update(`${ts}.${hits[1]!.body}`).digest("hex")).toBe(sig);
    expect(JSON.parse(hits[1]!.body)).toMatchObject({ type: "flow.action", ticket: { id: t.id, number: t.number }, flow: { id: flowId } });
    const full = await get(A.auth, `flows/instances/${run!.id}`);
    expect(full.steps.find((s: { nodeId: string; event: string }) => s.nodeId === "A" && s.event === "completed").detail).toEqual({ endpoint: "ERP", status: 200, data: { id: "ERP-9" } });
  });

  it("não alcança rede interna: nem no cadastro, nem quando o DNS aponta para dentro", async () => {
    const A = await signup("Flow SSRF");
    for (const url of ["http://exemplo.com/x", "https://127.0.0.1/x", "https://169.254.169.254/latest", "https://[::ffff:10.0.0.1]/", "https://2130706433/", "https://u:p@exemplo.com/", "ftp://x"])
      expect((await post(A.auth, "webhook-endpoints", { name: url.slice(0, 100), url })).status, url).toBe(400);
    const ep = (await post(A.auth, "webhook-endpoints", { name: "local", url: `https://localhost:${(target.address() as AddressInfo).port}/` }).expect(201)).body;
    const id = await publish(A, oneAction("ticket.created", {}, "webhook", { endpointId: ep.id }));
    const before = hits.length;
    await open(A);
    await drain();
    expect((await runs(A, `flowId=${id}`))[0]).toMatchObject({ status: "failed", error: "private_address" });
    expect(hits).toHaveLength(before);
    for (const ip of ["10.1.2.3", "172.31.0.1", "192.168.24.3", "100.64.0.1", "::1", "fe80::1", "fd00::1", "::ffff:192.168.0.1", "::ffff:c0a8:1", "64:ff9b::a00:1", "x"]) expect(isPublicAddress(ip), ip).toBe(false);
    for (const ip of ["8.8.8.8", "172.32.0.1", "2606:4700::1111"]) expect(isPublicAddress(ip), ip).toBe(true);
  });
});

it("rodar à mão: gatilho manual é de toda a equipe, uma execução por vez em cada chamado", async () => {
  const A = await signup("Flow manual");
  const tech = await member(A, "technician");
  const manual = await publish(A, draw([{ id: "S", kind: "start", at: [0, 0], trigger: "manual", config: {} }, { id: "T", kind: "task", at: [1, 0], name: "Checklist", config: { assignee: "ticket_assignee" } }, { id: "E", kind: "end", at: [2, 0] }],
    [{ from: "S", to: "T" }, { from: "T", to: "E" }]));
  const auto = await publish(A, { template: "blank" });
  const t = await open(A, { assigneeId: tech.id });
  await post(tech.auth, `flows/${auto}/run`, { ticketId: t.id }).expect(403);
  await post(tech.auth, `flows/${manual}/run`, { ticketId: t.id }).expect(201);
  expect((await post(tech.auth, `flows/${manual}/run`, { ticketId: t.id }).expect(409)).body.code).toBe("already_running");
  const [task] = await get(tech.auth, "flows/tasks");
  await post(tech.auth, `flows/tasks/${task.id}/complete`).expect(200);
  await post(tech.auth, `flows/${manual}/run`, { ticketId: t.id }).expect(201);
});
