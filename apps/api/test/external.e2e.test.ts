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
const ask = [field("assunto", "text", { required: true }), field("anexo", "file")];
/** Pedido com devolução: gestor aprova, devolve com motivo ou recusa; quem pediu corrige. */
function xml(form: object[] = ask) {
  const outcomes = [{ key: "ok", label: "Aprovar" }, { key: "back", label: "Devolver", commentRequired: true }, { key: "no", label: "Recusar" }];
  return buildBpmn({
    id: "p", name: "Pedido",
    lanes: [{ id: "L1", name: "Solicitante", rows: 1, assignee: "starter" }, { id: "L2", name: "Gestão", rows: 2, assignee: "manager" }],
    nodes: [
      { id: "Start", kind: "start", at: [0, 0], trigger: "form.submitted", name: "Pedido", config: { title: "{{starter.company}}: {{data.assunto}}", form } },
      { id: "Triage", kind: "task", at: [1, 1], name: "Triagem", config: { assignee: "lane", form: [field("custo_interno", "money")] } },
      { id: "Review", kind: "task", at: [2, 1], name: "Aprovação", config: { assignee: "lane", outcomes } },
      { id: "Gw", kind: "xor", at: [3, 1], name: "Aprovado?" },
      { id: "Fix", kind: "task", at: [3, 0], name: "Corrigir o pedido", config: { assignee: "lane", form } },
      { id: "Tell", kind: "action", at: [4, 1], action: "notify", name: "Avisar", config: { to: ["starter"], title: "Aprovado: {{data.assunto}}", body: "Olá, {{starter.name}}" } },
      { id: "End", kind: "end", at: [5, 1], name: "Atendido" }, { id: "EndNo", kind: "end", at: [4, 2], name: "Recusado" },
    ] as BuildNode[],
    flows: [{ from: "Start", to: "Triage" }, { from: "Triage", to: "Review" }, { from: "Review", to: "Gw" }, { from: "Gw", to: "Tell", when: 'steps.Review.outcome == "ok"' }, { from: "Gw", to: "Fix", when: 'steps.Review.outcome == "back"' },
      { from: "Gw", to: "EndNo", default: true }, { from: "Fix", to: "Review" }, { from: "Tell", to: "End" }],
  });
}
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
const rui = { name: "Rui Prado", email: "rui@fora.test", company: "Fora Ltda" };

beforeAll(async () => {
  const { createApp } = await import("../dist/app.factory.js");
  const { FlowWorker } = await import("../dist/flow/flow.worker.js");
  app = await createApp(); await app.init();
  server = app.getHttpServer();
  worker = app.get(FlowWorker, { strict: false });
});
afterAll(async () => { await app?.close(); await owner.end(); });

describe("abrir o processo para fora", () => {
  it("só a gestão abre, só processo publicado e sem campo que mostre dado interno", async () => {
    const A = await signup("Ext A"), B = await signup("Ext B");
    const tech = await member(A, "technician"), coord = await member(A, "coordinator");
    const draft = (await post(A.auth, "flows", { name: "Rascunho", kind: "process", xml: xml() }).expect(201)).body.id;
    expect((await open(A, draft, { link: true }).expect(409)).body.code).toBe("flow_not_published");
    const id = await publish(A, xml());
    for (const p of [tech, coord]) await request(server).put(`/v1/flows/${id}/access`).set(p.auth).send({ portal: true, link: true }).expect(403);
    await request(server).get(`/v1/flows/${id}/access`).set(tech.auth).expect(403);
    await open(B, id, { link: true }).expect(404);
    expect(await get(A.auth, `flows/${id}/access`)).toMatchObject({ portal: false, link: false, linkKey: null, issues: [] });

    const inner = await publish(A, xml([...ask, field("quem", "person"), field("empresa", "client")]));
    expect((await open(A, inner, { portal: true }).expect(422)).body).toMatchObject({ code: "flow_invalid", issues: [{ code: "external_field", nodeId: "Start", detail: "quem" }, { detail: "empresa" }, { nodeId: "Fix" }, { nodeId: "Fix" }] });

    // Depois de aberto, uma versão nova com esse tipo de campo não publica.
    const a = (await open(A, id, { link: true, message: "Respondemos em até 1 dia." }).expect(200)).body;
    expect(a.linkKey).toMatch(/^[\w-]{22}$/);
    // A lista e o detalhe levam a chave para a gestão copiar; o resto da equipe não recebe.
    const seen = async (p: Person) => [(await get(p.auth, "flows?kind=process")).find((x: { id: string }) => x.id === id).linkKey, (await get(p.auth, `flows/${id}`)).linkKey];
    expect(await seen(A)).toEqual([a.linkKey, a.linkKey]);
    expect(await seen(tech)).toEqual([null, null]);
    const f = await get(A.auth, `flows/${id}`);
    const u = (await request(server).patch(`/v1/flows/${id}`).set(A.auth).send({ rev: f.rev, xml: xml([...ask, field("quem", "person")]) }).expect(200)).body;
    expect(u.issues[0]).toMatchObject({ code: "external_field" });
    await post(A.auth, `flows/${id}/publish`, { rev: u.rev }).expect(422);

    // Trocar o endereço derruba o anterior; desligar derruba o atual.
    const r = (await post(A.auth, `flows/${id}/access/rotate`).expect(200)).body;
    expect(r.linkKey).not.toBe(a.linkKey);
    await request(server).get(`/v1/public/requests/${a.linkKey}`).expect(404);
    expect(await see(`requests/${r.linkKey}`)).toEqual({ name: "Pedido de acesso", description: null, organization: "Ext A", currency: "BRL", form: ask });
    await open(A, id, { portal: true }).expect(200);
    await request(server).get(`/v1/public/requests/${r.linkKey}`).expect(404);
    expect((await post(A.auth, `flows/${id}/access/rotate`).expect(409)).body.code).toBe("link_off");
  });

  it("link público: pede, acompanha, corrige o que voltou e nunca vê o que é interno", async () => {
    const A = await signup("Link A");
    const id = await publish(A, xml());
    const key = (await open(A, id, { link: true }).expect(200)).body.linkKey as string;
    expect((await pub(`requests/${key}`, { ...rui, data: {} }).expect(422)).body).toMatchObject({ code: "form_invalid", errors: [{ field: "assunto", code: "required" }] });
    await pub(`requests/${key}`, { data: { assunto: "x" } }).expect(400); // sem dizer quem é
    await pub(`requests/${key}`, { ...rui, website: "spam", data: { assunto: "x" } }).expect(400);
    await pub("requests/nada", { ...rui, data: { assunto: "x" } }).expect(404);

    const file = (await send(`public/requests/${key}/files?name=contrato.pdf`, Buffer.from("pdf")).expect(201)).body;
    const s = (await pub(`requests/${key}`, { ...rui, data: { assunto: "Acesso VPN", anexo: [file.id] } }).expect(201)).body;
    const run = await caseOf(A, id);
    expect(run).toMatchObject({ title: "Fora Ltda: Acesso VPN", startedBy: "Rui Prado", origin: "link", requesterCompany: "Fora Ltda" });
    expect(await get(A.auth, `flows/instances?q=rui`)).toMatchObject({ items: [{ id: run.id }] });
    const [db] = await owner`SELECT track_hash FROM flow_instances WHERE id = ${run.id}`;
    expect(db!.track_hash).not.toBe(s.token); // no banco, só o hash

    let c = await see(`track/${s.token}`);
    expect(c).toMatchObject({ status: "running", process: "Pedido de acesso", organization: "Link A", tasks: [], current: [], data: { assunto: "Acesso VPN", anexo: [{ name: "contrato.pdf" }] } });
    expect(c.id).toBeUndefined();
    await answer(A, run.id, { data: { custo_interno: 900 }, comment: "cliente difícil" });
    await answer(A, run.id, { outcome: "back", comment: "Falta dizer o prazo." });
    c = await see(`track/${s.token}`);
    expect(c).toMatchObject({ status: "waiting", tasks: [{ name: "Corrigir o pedido", reason: "Falta dizer o prazo.", form: ask }] });
    expect(JSON.stringify(c)).not.toMatch(/custo_interno|difícil|Triagem|Aprovação|Admin/);

    // Para a equipe, a tarefa está com quem pediu: não entra na caixa de ninguém, e a gestão pode responder por telefone.
    expect(await get(A.auth, "flows/tasks?scope=mine")).toEqual([]);
    const waiting = await taskOf(A, run.id);
    expect(waiting).toMatchObject({ external: true, origin: "link", assigneeName: null, canComplete: true });
    expect((await caseOf(A, id)).waitingOn).toMatchObject([{ external: true, owner: null }]);

    const extra = (await send(`public/track/${s.token}/files?name=prazo.txt`, Buffer.from("até sexta")).expect(201)).body;
    c = (await pub(`track/${s.token}/tasks/${waiting.id}`, { data: { assunto: "Acesso VPN até sexta", anexo: [file.id, extra.id] } }).expect(200)).body;
    expect(c).toMatchObject({ status: "running", tasks: [], data: { assunto: "Acesso VPN até sexta" } });
    expect((await pub(`track/${s.token}/tasks/${waiting.id}`, { data: { assunto: "de novo" } }).expect(409)).body.code).toBe("already_done");
    const internal = await taskOf(A, run.id); // a tarefa seguinte é da equipe
    await pub(`track/${s.token}/tasks/${internal.id}`, { outcome: "ok" }).expect(409);
    await send(`public/track/${s.token}/files?name=x.txt`, Buffer.from("x")).expect(409);
    await answer(A, run.id, { outcome: "ok" }); await drain();
    c = await see(`track/${s.token}`);
    expect(c.status).toBe("completed");
    expect(kinds(c)).toEqual(["received", "answered", "message", "finished"]);
    expect(c.events[2]).toMatchObject({ title: "Aprovado: Acesso VPN até sexta", body: "Olá, Rui Prado" });
    const dl = await request(server).get(`/v1/public/track/${s.token}/files/${file.id}`).buffer().parse((r, cb) => { const b: Buffer[] = []; r.on("data", (d: Buffer) => b.push(d)); r.on("end", () => cb(null, Buffer.concat(b))); }).expect(200);
    expect(dl.body.toString()).toBe("pdf");
    expect(dl.headers["content-disposition"]).toMatch(/^attachment/);

    // Com as etapas à mostra, o cliente vê os nomes delas, sem quem fez nem o que comentou.
    await open(A, id, { link: true, showSteps: true }).expect(200);
    c = await see(`track/${s.token}`);
    expect(c.events.map((e: { name?: string }) => e.name).filter(Boolean)).toEqual(["Triagem", "Aprovação", "Corrigir o pedido", "Aprovação", "Atendido"]);
    expect(JSON.stringify(c)).not.toMatch(/difícil|custo_interno/);

    // A equipe gera outro endereço para quem perdeu o seu.
    const again = (await post(A.auth, `flows/instances/${run.id}/tracking`).expect(200)).body.token;
    await request(server).get(`/v1/public/track/${s.token}`).expect(404);
    expect((await see(`track/${again}`)).number).toBe(s.number);
    const audit = await owner`SELECT actor_type, actor_id, action FROM audit_events WHERE tenant_id = ${A.tenantId} AND actor_type = 'system' AND action IN ('flow.started', 'flow.task_completed')`;
    expect(audit).toHaveLength(2);
  });

  it("arquivo do link vale só no processo em que foi enviado, e só para quem não tem conta", async () => {
    const A = await signup("Arq A"), B = await signup("Arq B");
    const [one, two, other] = [await publish(A, xml()), await publish(A, xml()), await publish(B, xml())];
    const key = async (o: Org, id: string) => (await open(o, id, { link: true }).expect(200)).body.linkKey as string;
    const [k1, k2, k3] = [await key(A, one), await key(A, two), await key(B, other)];
    const file = (await send(`public/requests/${k1}/files?name=a.txt`, Buffer.from("a")).expect(201)).body.id;
    for (const k of [k2, k3]) await pub(`requests/${k}`, { ...rui, data: { assunto: "x", anexo: [file] } }).expect(422);
    await post(A.auth, `flows/${one}/start`, { data: { assunto: "x", anexo: [file] } }).expect(422);
    const mine = (await send("flows/files?name=b.txt", Buffer.from("b"), A.auth).expect(201)).body.id;
    await pub(`requests/${k1}`, { ...rui, data: { assunto: "x", anexo: [mine] } }).expect(422);
    expect((await send(`public/requests/${k1}/files?name=g.bin`, Buffer.alloc(10 * 1024 * 1024 + 1)).expect(400)).body.code).toBe("file_too_large");
    const t1 = (await pub(`requests/${k1}`, { ...rui, data: { assunto: "x", anexo: [file] } }).expect(201)).body.token;
    const t2 = (await pub(`requests/${k1}`, { ...rui, data: { assunto: "y" } }).expect(201)).body.token;
    await request(server).get(`/v1/public/track/${t1}/files/${file}`).expect(200);
    await request(server).get(`/v1/public/track/${t2}/files/${file}`).expect(404);

    // Processo pausado, limite do dia e módulo desligado.
    await post(A.auth, `flows/${one}/pause`).expect(200);
    expect((await pub(`requests/${k1}`, { ...rui, data: { assunto: "x" } }).expect(409)).body.code).toBe("flow_not_active");
    await post(A.auth, `flows/${one}/resume`).expect(200);
    await owner`INSERT INTO flow_instances (tenant_id, flow_id, version_id, trigger_type, state, origin) SELECT tenant_id, flow_id, version_id, 'manual', '{}', 'link' FROM flow_instances, generate_series(1, 298) WHERE flow_id = ${one} AND number = (SELECT min(number) FROM flow_instances WHERE flow_id = ${one})`;
    expect((await pub(`requests/${k1}`, { ...rui, data: { assunto: "x" } }).expect(429)).body.code).toBe("daily_limit");
    await owner`UPDATE tenants SET modules = '{"flow": false}' WHERE id = ${A.tenantId}`;
    await request(server).get(`/v1/public/requests/${k2}`).expect(403);
    await request(server).get(`/v1/public/track/${t1}`).expect(403);
  });

  it("portal: o cliente vê os processos abertos, inicia, acompanha só os seus e responde", async () => {
    const A = await signup("Portal A"), B = await signup("Portal B");
    const acme = (await post(A.auth, "clients", { name: "Acme" }).expect(201)).body.id;
    const ana = await customer(A, "Ana", acme), beto = await customer(A, "Beto", acme);
    const id = await publish(A, xml()), hidden = await publish(A, xml());
    expect(await get(ana.auth, "portal/processes")).toEqual([]);
    await open(A, id, { portal: true }).expect(200);
    await open(A, hidden, { link: true }).expect(200);
    expect(await get(ana.auth, "portal/processes")).toEqual([{ id, name: "Pedido de acesso", description: null }]);
    await request(server).get(`/v1/portal/processes/${hidden}`).set(ana.auth).expect(404);
    await post(ana.auth, `portal/processes/${hidden}/start`, { data: { assunto: "x" } }).expect(404);
    await request(server).get("/v1/portal/processes").set(B.auth).expect(403); // rota só do solicitante
    await request(server).get("/v1/flows/instances").set(ana.auth).expect(403);

    const file = (await send("portal/files?name=a.txt", Buffer.from("a"), ana.auth).expect(201)).body.id;
    await post(beto.auth, `portal/processes/${id}/start`, { data: { assunto: "x", anexo: [file] } }).expect(422); // arquivo é da Ana
    const s = (await post(ana.auth, `portal/processes/${id}/start`, { data: { assunto: "Notebook", anexo: [file] } }).expect(201)).body;
    expect(await caseOf(A, id)).toMatchObject({ title: "Acme: Notebook", startedBy: "Ana", origin: "portal", requesterCompany: "Acme" });
    expect(await get(beto.auth, "portal/cases")).toEqual([]);
    await request(server).get(`/v1/portal/cases/${s.id}`).set(beto.auth).expect(404);
    await post(A.auth, `flows/instances/${s.id}/tracking`).expect(404); // endereço público é só do link

    await answer(A, s.id, {}); await answer(A, s.id, { outcome: "back", comment: "Qual modelo?" });
    expect(await get(ana.auth, "portal/cases")).toMatchObject([{ id: s.id, status: "waiting", title: "Acme: Notebook" }]);
    const c = await get(ana.auth, `portal/cases/${s.id}`);
    await post(beto.auth, `portal/cases/${s.id}/tasks/${c.tasks[0].id}`, { data: { assunto: "x" } }).expect(404);
    expect((await post(ana.auth, `portal/cases/${s.id}/tasks/${c.tasks[0].id}`, { data: { assunto: "Notebook i7", anexo: [file] } }).expect(200)).body).toMatchObject({ status: "running" });
    await request(server).get(`/v1/portal/cases/${s.id}/files/${file}`).set(ana.auth).expect(200);
    await answer(A, s.id, { outcome: "no" });
    expect(await get(ana.auth, "portal/cases")).toMatchObject([{ status: "completed" }]);
  });

  it("a equipe pode assumir a tarefa de quem pediu e devolver; etapa interna não vai para fora", async () => {
    const A = await signup("Devolve A");
    const id = await publish(A, xml());
    const key = (await open(A, id, { link: true }).expect(200)).body.linkKey;
    const token = (await pub(`requests/${key}`, { ...rui, data: { assunto: "x" } }).expect(201)).body.token;
    const run = await caseOf(A, id);
    const triage = await taskOf(A, run.id);
    expect((await post(A.auth, `flows/tasks/${triage.id}/reassign`, { to: "starter" }).expect(400)).body.code).toBe("invalid_assignee");
    await answer(A, run.id, {}); await answer(A, run.id, { outcome: "back", comment: "?" });
    const fix = await taskOf(A, run.id);
    await post(A.auth, `flows/tasks/${fix.id}/reassign`, { to: "me" }).expect(200);
    expect((await see(`track/${token}`)).status).toBe("running");
    await pub(`track/${token}/tasks/${fix.id}`, { data: { assunto: "y" } }).expect(409);
    await post(A.auth, `flows/tasks/${fix.id}/reassign`, { to: "starter" }).expect(200);
    expect((await see(`track/${token}`)).status).toBe("waiting");
    await post(A.auth, `flows/instances/${run.id}/cancel`).expect(200);
    const c = await see(`track/${token}`);
    expect([c.status, kinds(c)]).toEqual(["cancelled", ["received", "cancelled"]]);
  });

  it("mapa, quem cuida e respostas: cada um só com a opção ligada; campos e comentário só da etapa marcada", async () => {
    const A = await signup("Mapa A");
    const adminEmail = (await get(A.auth, "auth/me")).identity.email as string;
    const chief = await member(A, "manager");
    const source = (shared: boolean) => buildBpmn({
      id: "p", name: "Orçamento",
      nodes: [
        { id: "Start", kind: "start", at: [0, 0], trigger: "form.submitted", name: "Pedido", config: { title: "{{data.assunto}}", form: ask } },
        { id: "Quote", kind: "task", at: [1, 0], name: "Orçar", config: { assignee: "manager", instructions: "Margem mínima 30%", ...(shared ? { shared: true } : {}),
          form: [field("valor", "money"), field("proposta", "file"), field("vendedor", "person")] } },
        { id: "Check", kind: "task", at: [2, 0], name: "Conferir", config: { assignee: "manager", form: [field("valor", "money"), field("custo", "money")], outcomes: [{ key: "ok", label: "Aprovar" }, { key: "no", label: "Recusar" }] } },
        { id: "Gw", kind: "xor", at: [3, 0], name: "Pode?" }, { id: "Ship", kind: "task", at: [4, 0], name: "Entregar", config: { assignee: "technician" } },
        { id: "End", kind: "end", at: [5, 0], name: "Entregue" }, { id: "EndNo", kind: "end", at: [4, 1], name: "Recusado" },
      ] as BuildNode[],
      flows: [{ from: "Start", to: "Quote" }, { from: "Quote", to: "Check" }, { from: "Check", to: "Gw" }, { from: "Gw", to: "Ship", when: 'steps.Check.outcome == "ok"' }, { from: "Gw", to: "EndNo", default: true }, { from: "Ship", to: "End" }],
    });
    const run = async (shared: boolean) => {
      const id = await publish(A, source(shared));
      const key = (await open(A, id, { link: true }).expect(200)).body.linkKey as string;
      const token = (await pub(`requests/${key}`, { ...rui, data: { assunto: "Notebook" } }).expect(201)).body.token as string;
      const c = await caseOf(A, id);
      const pdf = (await send("flows/files?name=proposta.pdf", Buffer.from("pdf"), A.auth).expect(201)).body.id as string;
      const t = await taskOf(A, c.id);
      expect((await get(A.auth, `flows/tasks/${t.id}`)).shared).toBe(shared); // quem responde é avisado
      await post(A.auth, `flows/tasks/${t.id}/reassign`, { to: chief.id, comment: "repasse interno" }).expect(200);
      await answer(A, c.id, { data: { valor: 5000, proposta: [pdf], vendedor: chief.id }, comment: "Validade de 10 dias." });
      return { id, token, pdf, c, see: () => see(`track/${token}`) };
    };
    const r = await run(true);
    const SECRET = /Margem|custo|vendedor|repasse|steps\.Check|conditionExpression|axion:\w+=/;

    // Nada ligado: nada além do que já aparecia.
    let v = await r.see();
    expect(v).toMatchObject({ map: null, current: [] });
    expect(kinds(v)).toEqual(["received"]);
    expect(JSON.stringify(v)).not.toMatch(/Orçar|Conferir|Validade|Admin|5000/);
    await request(server).get(`/v1/public/track/${r.token}/files/${r.pdf}`).expect(404);

    // Cada opção libera só o que diz, e traz o nome das etapas junto.
    expect((await open(A, r.id, { link: true, showMap: true }).expect(200)).body).toMatchObject({ showSteps: true, showMap: true, showPeople: false, showAnswers: false, shared: ["Orçar"] });
    v = await r.see();
    expect(v.map.trail).toMatchObject({ at: ["Check"], nodes: ["Start", "Quote", "Check"] });
    expect(v.map.trail.now).toHaveLength(1);
    expect(v.map.xml).toContain("Entregar");
    expect(v.current).toEqual([{ name: "Conferir", since: expect.any(String) }]);
    expect(JSON.stringify(v)).not.toMatch(SECRET); expect(JSON.stringify(v)).not.toMatch(/Validade|Admin|5000/);

    await open(A, r.id, { link: true, showPeople: true }).expect(200);
    v = await r.see();
    expect(v.map).toBeNull();
    expect(v.events[1]).toEqual({ kind: "step", name: "Orçar", by: "Admin", at: expect.any(String) });
    expect(v.current).toMatchObject([{ name: "Conferir", who: null, role: "manager" }]);

    // Outra etapa, não marcada, muda o mesmo campo: o cliente continua lendo o que a marcada respondeu.
    await answer(A, r.c.id, { outcome: "ok", data: { valor: 9999, custo: 1234 }, comment: "cliente chato" });
    await open(A, r.id, { link: true, showAnswers: true }).expect(200);
    v = await r.see();
    expect(v.events[1]).toMatchObject({ name: "Orçar", body: "Validade de 10 dias.", data: { valor: 5000, proposta: [{ id: r.pdf, name: "proposta.pdf" }] } });
    expect(v.events[1].fields.map((f: { key: string }) => f.key)).toEqual(["valor", "proposta"]);
    expect(v.events[2]).toEqual({ kind: "step", name: "Conferir", answer: "Aprovar", at: expect.any(String) });
    await request(server).get(`/v1/public/track/${r.token}/files/${r.pdf}`).expect(200);

    // Tudo ligado: continua sem e-mail, instrução, regra, repasse, comentário e campo de etapa não marcada.
    await open(A, r.id, { link: true, showMap: true, showPeople: true, showAnswers: true }).expect(200);
    v = await r.see();
    expect(v.current).toMatchObject([{ name: "Entregar", role: "technician" }]);
    expect(JSON.stringify(v)).not.toMatch(SECRET); expect(JSON.stringify(v)).not.toMatch(/9999|1234|chato/);
    for (const x of [adminEmail, A.id, chief.id, "@test.axion"]) expect(JSON.stringify(v)).not.toContain(x);

    // Etapa que falha ou caso cancelado: o mapa mostra onde parou, sem dizer que falhou.
    await post(A.auth, `flows/instances/${r.c.id}/cancel`).expect(200);
    v = await r.see();
    expect([v.status, v.current, v.map.trail.at]).toEqual(["cancelled", [], []]);

    // Etapa não marcada: com as respostas à mostra, só a opção; quem comentou achando que era interno segue protegido.
    const n = await run(false);
    expect((await open(A, n.id, { link: true, showAnswers: true }).expect(200)).body.shared).toEqual([]);
    v = await n.see();
    expect(v.events[1]).toEqual({ kind: "step", name: "Orçar", at: expect.any(String) });
    await request(server).get(`/v1/public/track/${n.token}/files/${n.pdf}`).expect(404);
  });
});
