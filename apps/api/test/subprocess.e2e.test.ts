import { randomUUID } from "node:crypto";
import postgres from "postgres";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import { buildBpmn, type BuildNode } from "@axion/flow";

let app: INestApplication;
let server: ReturnType<INestApplication["getHttpServer"]>;
let worker: { runOnce(): Promise<number> };
const owner = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });

type Auth = { Authorization: string };
interface Person { auth: Auth; id: string }
interface Org extends Person { tenantId: string }
const me = async (auth: Auth) => (await request(server).get("/v1/auth/me").set(auth).expect(200)).body.identity.id as string;
async function signup(name: string): Promise<Org> {
  const r = await request(server).post("/v1/auth/signup").send({ tenantName: name, name: "Admin", email: `ex-${randomUUID()}@test.axion`, password: "senha-muito-segura-123" }).expect(201);
  const auth = { Authorization: `Bearer ${r.body.token}` };
  return { tenantId: r.body.tenantId, auth, id: await me(auth) };
}
async function member(o: Org, role: string): Promise<Person> {
  const inv = await request(server).post("/v1/team/invitations").set(o.auth).send({ email: `m-${randomUUID()}@test.axion`, role }).expect(201);
  const r = await request(server).post(`/v1/auth/invitations/${inv.body.token}/accept`).send({ name: `Pessoa ${role}`, password: "outra-senha-segura-123" });
  const auth = { Authorization: `Bearer ${r.body.token}` };
  return { auth, id: await me(auth) };
}
/** Pessoa de uma empresa cliente, com acesso ao portal. */
async function customer(o: Org, name: string, clientOrgId: string): Promise<Person> {
  const c = await post(o.auth, `clients/${clientOrgId}/contacts`, { name, email: `c-${randomUUID()}@test.axion` }).expect(201);
  const inv = await post(o.auth, `contacts/${c.body.id}/portal-invite`).expect(201);
  const r = await request(server).post(`/v1/auth/invitations/${inv.body.token}/accept`).send({ name, password: "outra-senha-segura-123" });
  const auth = { Authorization: `Bearer ${r.body.token}` };
  return { auth, id: await me(auth) };
}
const get = async (a: Auth, path: string) => (await request(server).get(`/v1/${path}`).set(a).expect(200)).body;
const post = (a: Auth, path: string, body: object = {}) => request(server).post(`/v1/${path}`).set(a).send(body);
const pub = (path: string, body: object) => request(server).post(`/v1/public/${path}`).send(body);
const see = async (path: string) => (await request(server).get(`/v1/public/${path}`).expect(200)).body;
const drain = async () => { for (let i = 0; i < 50 && (await worker.runOnce()); i++); };
const send = (path: string, body: Buffer, a?: Auth) => { const r = request(server).post(`/v1/${path}`).set("Content-Type", "application/octet-stream"); return (a ? r.set(a) : r).send(body); };
const kinds = (c: { events: { kind: string }[] }) => c.events.map((e) => e.kind);

const field = (key: string, type = "text", more: object = {}) => ({ key, label: key, type, ...more });
const nodes = (n: object[]) => n as BuildNode[];
/** Compra: pede, cota e termina comprada ou negada. */
const buy = (start: object[] = [field("item", "text", { required: true }), field("custo", "money"), field("anexos", "file")]) => buildBpmn({ id: "c", name: "Compra", nodes: nodes([
  { id: "Start", kind: "start", at: [0, 0], trigger: "form.submitted", config: { title: "Compra de {{data.item}}", form: start } },
  { id: "Quote", kind: "task", at: [1, 0], name: "Cotar", config: { assignee: "manager", outcomes: [{ key: "ok", label: "Comprar" }, { key: "no", label: "Negar" }], form: [field("pedido"), field("nota", "file"), field("segredo")] } },
  { id: "Gw", kind: "xor", at: [2, 0] }, { id: "Bought", kind: "end", at: [3, 0], name: "Comprado" }, { id: "Denied", kind: "end", at: [3, 1], name: "Negado" }]),
  flows: [{ from: "Start", to: "Quote" }, { from: "Quote", to: "Gw" }, { from: "Gw", to: "Bought", when: 'steps.Quote.outcome == "ok"' }, { from: "Gw", to: "Denied", default: true }] });
/** Projeto: chama a compra, decide pelo fim dela e só então entrega. */
const project = (flowId: string, config: object = {}) => buildBpmn({ id: "p", name: "Projeto", nodes: nodes([
  { id: "Start", kind: "start", at: [0, 0], trigger: "form.submitted", config: { title: "{{data.nome}}", form: [field("nome", "text", { required: true }), field("valor", "money"), field("docs", "file")] } },
  { id: "Buy", kind: "call", at: [1, 0], name: "Comprar servidor", config: { flowId, map: { item: "nome", custo: "valor", anexos: "docs" }, form: [field("pedido"), field("nota", "file")], ...config } },
  { id: "Gw", kind: "xor", at: [2, 0] }, { id: "Deliver", kind: "task", at: [3, 0], name: "Entregar", config: { assignee: "starter", instructions: "Pedido {{data.pedido}}" } },
  { id: "End", kind: "end", at: [4, 0], name: "Entregue" }, { id: "Stop", kind: "end", at: [3, 1], name: "Sem compra" }]),
  flows: [{ from: "Start", to: "Buy" }, { from: "Buy", to: "Gw" }, { from: "Gw", to: "Deliver", when: 'steps.Buy.outcome == "Bought"' }, { from: "Gw", to: "Stop", default: true }, { from: "Deliver", to: "End" }] });
async function publish(o: Org, source: string) {
  const f = (await post(o.auth, "flows", { name: "Pedido de acesso", kind: "process", xml: source }).expect(201)).body;
  const p = await post(o.auth, `flows/${f.id}/publish`, { rev: f.rev });
  expect(p.status, JSON.stringify(p.body)).toBe(200);
  return f.id as string;
}
const open = (o: Org, id: string, body: object) => request(server).put(`/v1/flows/${id}/access`).set(o.auth).send({ portal: false, link: false, ...body });
const taskOf = async (o: Org, instanceId: string) => (await get(o.auth, `flows/tasks?instanceId=${instanceId}&scope=all`))[0];
const caseOf = async (o: Org, flowId: string) => (await get(o.auth, `flows/instances?flowId=${flowId}`)).items[0];
const answer = async (o: Org, instanceId: string, body: object) => post(o.auth, `flows/tasks/${(await taskOf(o, instanceId)).id}/complete`, body).expect(200);
const runOf = (o: Org, id: string) => get(o.auth, `flows/instances/${id}`);
const start = async (p: Person, flowId: string, data: object) => { const r = await post(p.auth, `flows/${flowId}/start`, { data }); expect(r.status, JSON.stringify(r.body)).toBe(201); await drain(); return r.body.instanceId as string; };

beforeAll(async () => {
  const { createApp } = await import("../dist/app.factory.js");
  const { FlowWorker } = await import("../dist/flow/flow.worker.js");
  app = await createApp(); await app.init();
  server = app.getHttpServer();
  worker = app.get(FlowWorker, { strict: false });
});
afterAll(async () => { await app?.close(); await owner.end(); });

describe("subprocesso", () => {
  it("inicia o outro processo com os dados, espera, traz o resultado e segue", async () => {
    const A = await signup("Sub A");
    const tech = await member(A, "technician");
    const child = await publish(A, buy()), parent = await publish(A, project(child));
    expect(await get(A.auth, `flows/${child}/contract`)).toMatchObject({ start: [{ key: "item" }, { key: "custo" }, { key: "anexos" }], fields: [{ key: "item" }, { key: "custo" }, { key: "anexos" }, { key: "pedido" }, { key: "nota" }, { key: "segredo" }], ends: [{ id: "Bought", name: "Comprado" }, { id: "Denied", name: "Negado" }] });
    const doc = (await send("flows/files?name=escopo.pdf", Buffer.from("escopo"), tech.auth).expect(201)).body;
    const id = await start(tech, parent, { nome: "Servidor", valor: 1500.5, docs: [doc.id] });
    let p = await runOf(A, id);
    expect(p).toMatchObject({ status: "running", jobs: [{ kind: "call", status: "waiting", nodeName: "Comprar servidor" }], children: [{ title: "Compra de Servidor", status: "running" }] });
    const c = await runOf(A, p.children[0].id);
    expect(c).toMatchObject({ parent: { id, number: p.number }, startedBy: "Pessoa technician", data: { item: "Servidor", custo: 1500.5, anexos: [{ name: "escopo.pdf" }] } });
    expect(c.data.anexos[0].id).not.toBe(doc.id); // cópia: quem vê a compra não ganha acesso ao projeto
    await request(server).get(`/v1/flows/files/${c.data.anexos[0].id}`).set(A.auth).expect(200);
    expect((await get(A.auth, `flows/instances?flowId=${parent}`)).items[0].waitingOn).toMatchObject([{ kind: "call", child: c.number }]);

    const nota = (await send("flows/files?name=nota.pdf", Buffer.from("nota"), A.auth).expect(201)).body;
    await answer(A, c.id, { outcome: "ok", data: { pedido: "PO-9", nota: [nota.id], segredo: "margem" } });
    await drain();
    p = await runOf(A, id);
    expect(p.data).toMatchObject({ nome: "Servidor", pedido: "PO-9", nota: [{ name: "nota.pdf" }] });
    expect(JSON.stringify(p)).not.toContain("margem"); // só volta o que o desenho pediu
    expect(p.steps.find((s: { nodeId: string; event: string }) => s.nodeId === "Buy" && s.event === "completed").detail).toMatchObject({ outcome: "Bought", label: "Comprado", number: c.number });
    expect((await taskOf(A, id)).instructions).toBe("Pedido PO-9");
    // O caminho no desenho: só o ramo tomado, e a última seta leva à etapa em espera. A tarefa mostra o mesmo.
    expect(p.trail).toMatchObject({ nodes: ["Start", "Buy", "Gw", "Deliver"], at: ["Deliver"] });
    expect([p.trail.done.length, p.trail.now.length]).toEqual([2, 1]);
    expect(await get(tech.auth, `flows/tasks/${(await taskOf(A, id)).id}`)).toMatchObject({ trail: p.trail, xml: p.xml });
    await post(tech.auth, `flows/tasks/${(await taskOf(A, id)).id}/complete`, { data: {} }).expect(200);
    expect(await runOf(A, id)).toMatchObject({ status: "completed", trail: { now: [], at: [] } });

    // Fim diferente, caminho diferente.
    const other = await start(tech, parent, { nome: "Switch" });
    await answer(A, (await runOf(A, other)).children[0].id, { outcome: "no", data: {} });
    await drain();
    expect(await runOf(A, other)).toMatchObject({ status: "completed", steps: expect.arrayContaining([expect.objectContaining({ nodeName: "Sem compra" })]) });
  });

  it("cancelar o caso cancela o subprocesso; cancelar só o subprocesso para o caso, que pode ser retomado", async () => {
    const A = await signup("Sub C");
    const child = await publish(A, buy()), parent = await publish(A, project(child));
    const one = await start(A, parent, { nome: "Um" });
    const c1 = (await runOf(A, one)).children[0].id;
    await post(A.auth, `flows/instances/${one}/cancel`).expect(200);
    expect((await runOf(A, c1)).status).toBe("cancelled");
    await drain();
    expect((await runOf(A, one)).status).toBe("cancelled");

    const two = await start(A, parent, { nome: "Dois" });
    await post(A.auth, `flows/instances/${(await runOf(A, two)).children[0].id}/cancel`).expect(200);
    await drain();
    expect(await runOf(A, two)).toMatchObject({ status: "failed", error: "subprocess_cancelled" });
    await post(A.auth, `flows/instances/${two}/retry`).expect(200);
    await drain();
    const again = await runOf(A, two);
    expect(again).toMatchObject({ status: "running", children: [{ status: "cancelled" }, { status: "running" }] });
    await answer(A, again.children[1].id, { outcome: "ok", data: { pedido: "PO-1" } });
    await drain();
    expect((await runOf(A, two)).data.pedido).toBe("PO-1");
  });

  it("publicar confere o processo chamado, e quem é chamado não se arquiva", async () => {
    const A = await signup("Sub D"), B = await signup("Sub E");
    const child = await publish(A, buy());
    const draft = async (o: Org, xml: string) => (await post(o.auth, "flows", { name: "P", kind: "process", xml }).expect(201)).body as { id: string; rev: number };
    const issues = async (o: Org, xml: string) => { const f = await draft(o, xml); const r = await post(o.auth, `flows/${f.id}/publish`, { rev: f.rev }).expect(422); return r.body.issues.map((x: { code: string; detail?: string }) => `${x.code}:${x.detail}`); };
    expect((await issues(A, project(child, { map: { custo: "nome" }, form: [field("sumiu")] }))).sort()).toEqual(["call_field_required:item", "call_field_type:custo", "call_return_missing:sumiu", "unknown_field:data.pedido"]);
    expect(await issues(B, project(child))).toEqual(["unknown_reference:process"]); // de outra organização
    await request(server).get(`/v1/flows/${child}/contract`).set(B.auth).expect(404);

    const parent = await publish(A, project(child));
    expect((await get(A.auth, `flows/${child}`)).usedBy).toEqual([{ id: parent, name: "Pedido de acesso" }]);
    expect((await request(server).delete(`/v1/flows/${child}`).set(A.auth).expect(409)).body.code).toBe("flow_in_use");
    // Pausado: o caso para com o motivo e volta a andar quando o processo é retomado.
    await post(A.auth, `flows/${child}/pause`).expect(200);
    const id = await start(A, parent, { nome: "X" });
    expect(await runOf(A, id)).toMatchObject({ status: "failed", error: "subprocess_unavailable" });
    await post(A.auth, `flows/${child}/resume`).expect(200);
    await post(A.auth, `flows/instances/${id}/retry`).expect(200); await drain();
    expect((await runOf(A, id)).children).toHaveLength(1);
  });

  it("dois processos que se chamam param no limite", async () => {
    const A = await signup("Sub F");
    const simple = (flowId?: string) => buildBpmn({ id: "x", name: "X", nodes: nodes([{ id: "Start", kind: "start", at: [0, 0], trigger: "form.submitted", config: {} }, flowId ? { id: "Next", kind: "call", at: [1, 0], config: { flowId } } : { id: "Next", kind: "timer", at: [1, 0], duration: "PT1H" }, { id: "End", kind: "end", at: [2, 0] }]), flows: [{ from: "Start", to: "Next" }, { from: "Next", to: "End" }] });
    const a = await publish(A, simple()), b = await publish(A, simple(a));
    const f = await get(A.auth, `flows/${a}`);
    const self = (await request(server).patch(`/v1/flows/${a}`).set(A.auth).send({ rev: f.rev, xml: simple(a) }).expect(200)).body;
    expect(self.issues).toEqual([{ code: "self_call", nodeId: "Next" }]);
    const u = (await request(server).patch(`/v1/flows/${a}`).set(A.auth).send({ rev: self.rev, xml: simple(b) }).expect(200)).body;
    await post(A.auth, `flows/${a}/publish`, { rev: u.rev }).expect(200);
    await start(A, a, {});
    const all = (await get(A.auth, "flows/instances?kind=process")).items as { status: string }[];
    expect(all).toHaveLength(5);
    expect(all.filter((x) => x.status === "failed")).toHaveLength(1);
  });

  it("pedido do link: o cliente vê o próprio caso, e o subprocesso fica interno", async () => {
    const A = await signup("Sub G");
    const child = await publish(A, buy()), parent = await publish(A, project(child));
    const key = (await request(server).put(`/v1/flows/${parent}/access`).set(A.auth).send({ portal: false, link: true, showSteps: true }).expect(200)).body.linkKey;
    const s = (await pub(`requests/${key}`, { name: "Rui", email: "rui@fora.test", data: { nome: "Nobreak" } }).expect(201)).body;
    await drain();
    expect(await see(`track/${s.token}`)).toMatchObject({ status: "running", current: [{ name: "Comprar servidor" }], tasks: [] });
    const p = (await get(A.auth, `flows/instances?flowId=${parent}`)).items[0], c = (await runOf(A, p.id)).children[0];
    expect(await runOf(A, c.id)).toMatchObject({ origin: "team", startedBy: "Rui" });
    await answer(A, c.id, { outcome: "ok", data: { pedido: "PO-2", segredo: "margem" } });
    await drain();
    const v = await see(`track/${s.token}`);
    expect(v).toMatchObject({ status: "waiting", tasks: [{ name: "Entregar" }] });
    expect(JSON.stringify(v)).not.toContain("margem");
    expect(kinds(v)).toEqual(["received", "step"]);
  });
});
