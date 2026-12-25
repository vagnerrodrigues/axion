import { randomUUID } from "node:crypto";
import postgres from "postgres";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import { buildBpmn } from "@axion/flow";

let app: INestApplication;
let server: ReturnType<INestApplication["getHttpServer"]>;
let worker: { runOnce(): Promise<number> };
const owner = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });

type Auth = { Authorization: string };
interface Person { auth: Auth; id: string }
interface Org extends Person { tenantId: string }
const me = async (auth: Auth) => (await request(server).get("/v1/auth/me").set(auth).expect(200)).body.identity.id as string;
async function signup(name: string): Promise<Org> {
  const r = await request(server).post("/v1/auth/signup").send({ tenantName: name, name: "Admin", email: `pr-${randomUUID()}@test.axion`, password: "senha-muito-segura-123" }).expect(201);
  const auth = { Authorization: `Bearer ${r.body.token}` };
  return { tenantId: r.body.tenantId, auth, id: await me(auth) };
}
async function member(o: Org, role: string): Promise<Person> {
  const inv = await request(server).post("/v1/team/invitations").set(o.auth).send({ email: `m-${randomUUID()}@test.axion`, role }).expect(201);
  const r = await request(server).post(`/v1/auth/invitations/${inv.body.token}/accept`).send({ name: `Pessoa ${role}`, password: "outra-senha-segura-123" });
  const auth = { Authorization: `Bearer ${r.body.token}` };
  return { auth, id: await me(auth) };
}
const get = async (a: Auth, path: string) => (await request(server).get(`/v1/${path}`).set(a).expect(200)).body;
const post = (a: Auth, path: string, body: object = {}) => request(server).post(`/v1/${path}`).set(a).send(body);
const drain = async () => { for (let i = 0; i < 50 && (await worker.runOnce()); i++); };
async function publish(o: Org, body: object) {
  const f = (await post(o.auth, "flows", body).expect(201)).body;
  const p = await post(o.auth, `flows/${f.id}/publish`, { rev: f.rev });
  expect(p.body, JSON.stringify(p.body)).toMatchObject({ status: "active" });
  return f.id as string;
}
const task = async (p: Person, instanceId: string) => (await get(p.auth, `flows/tasks?instanceId=${instanceId}&scope=all`))[0];
const order = (valor: number) => ({ assunto: "Notebook", justificativa: "Equipe nova", itens: [{ descricao: "Notebook", quantidade: 2, valor }] });

beforeAll(async () => {
  const { createApp } = await import("../dist/app.factory.js");
  const { FlowWorker } = await import("../dist/flow/flow.worker.js");
  app = await createApp(); await app.init();
  server = app.getHttpServer();
  worker = app.get(FlowWorker, { strict: false });
});
afterAll(async () => { await app?.close(); await owner.end(); });

describe("processo com formulário, sem chamado", () => {
  it("solicitação de compra de ponta a ponta: pede, devolve, corrige, aprova em dois níveis e compra", async () => {
    const A = await signup("Processo A");
    const tech = await member(A, "technician");
    const id = await publish(A, { template: "purchase_request" });
    expect((await get(tech.auth, "flows?kind=process")).map((f: { id: string }) => f.id)).toEqual([id]);
    expect(await get(tech.auth, "flows?kind=automation")).toEqual([]);
    expect((await get(tech.auth, `flows/${id}/start`)).form.map((f: { key: string }) => f.key)).toEqual(["assunto", "itens", "para_quando", "justificativa", "cotacoes"]);

    const bad = (await post(tech.auth, `flows/${id}/start`, { data: { assunto: "x", itens: [{ descricao: "y", valor: "caro" }], hacker: 1 } }).expect(422)).body;
    expect(bad.code).toBe("form_invalid");
    expect(bad.errors.map((e: { field: string; code: string }) => `${e.field}:${e.code}`)).toEqual(["hacker:unknown", "itens.0.quantidade:required", "itens.0.valor:invalid", "justificativa:required"]);
    expect((await get(A.auth, "flows/instances")).items).toEqual([]);

    const c = (await post(tech.auth, `flows/${id}/start`, { data: order(100) }).expect(201)).body;
    expect(c).toMatchObject({ number: 1, title: "Notebook" });
    let t = await task(A, c.instanceId);
    expect(t).toMatchObject({ name: "Aprovação do gestor", hasForm: false, caseNumber: 1, caseTitle: "Notebook", ticketId: null });
    await post(tech.auth, `flows/tasks/${t.id}/complete`, { outcome: "approved" }).expect(403);
    expect((await post(A.auth, `flows/tasks/${t.id}/complete`, { outcome: "fix" }).expect(422)).body.code).toBe("comment_required");
    await post(A.auth, `flows/tasks/${t.id}/complete`, { outcome: "fix", comment: "Falta um item" }).expect(200);

    // Volta para quem pediu, com o que já estava preenchido.
    t = await task(tech, c.instanceId);
    expect(t).toMatchObject({ name: "Corrigir o pedido", assigneeId: tech.id, hasForm: true });
    const open = await get(tech.auth, `flows/tasks/${t.id}`);
    expect(open.notes).toMatchObject([{ task: "Aprovação do gestor", comment: "Falta um item", by: "Admin" }]);
    expect(open).toMatchObject({ data: { assunto: "Notebook" }, totals: { itens: { valor: 100 } } });
    expect(open.form).toHaveLength(5);
    await post(tech.auth, `flows/tasks/${t.id}/complete`, { data: {} }).expect(422);
    await post(tech.auth, `flows/tasks/${t.id}/complete`, { data: order(9000) }).expect(200);

    await post(A.auth, `flows/tasks/${(await task(A, c.instanceId)).id}/complete`, { outcome: "approved" }).expect(200);
    t = await task(A, c.instanceId);
    expect(t.name).toBe("Aprovação da diretoria"); // o total corrigido passou da alçada
    await post(A.auth, `flows/tasks/${t.id}/complete`, { outcome: "approved", data: { x: 1 } }).expect(422);
    await post(A.auth, `flows/tasks/${t.id}/complete`, { outcome: "approved" }).expect(200);
    t = await task(A, c.instanceId);
    await post(A.auth, `flows/tasks/${t.id}/complete`, { data: { fornecedor: "Loja", numero_pedido: "PO-1" } }).expect(200);
    await drain();

    const done = await get(tech.auth, `flows/instances/${c.instanceId}`);
    expect(done).toMatchObject({ status: "completed", kind: "process", number: 1, ticketId: null, data: { fornecedor: "Loja", numero_pedido: "PO-1" } });
    expect(done.fields.map((f: { key: string }) => f.key)).toContain("previsao_entrega");
    expect(done.steps.filter((s: { event: string; nodeId: string }) => s.event === "completed" && s.nodeId === "Fix")[0].detail.data.itens[0].valor).toBe(9000);
    const notes = (await get(tech.auth, "notifications")).items as { title: string; link: string }[];
    expect(notes.find((n) => n.title === "Compra feita: Notebook")!.link).toBe(`/flows/runs/${c.instanceId}`);
    expect(notes.find((n) => n.title === "Corrigir o pedido")!.link).toMatch(/^\/flows\/tasks\//);
    const [audit] = await owner`SELECT metadata FROM audit_events WHERE tenant_id = ${A.tenantId} AND action = 'flow.started'`;
    expect(audit!.metadata).toMatchObject({ case: 1 });
    expect(JSON.stringify(audit!.metadata)).not.toContain("Equipe nova"); // auditoria não copia o conteúdo do formulário
  });

  it("caso só aparece para quem participa ou para a gestão, e nunca para outra organização", async () => {
    const A = await signup("Processo vis A"), B = await signup("Processo vis B");
    const [t1, t2, coord] = [await member(A, "technician"), await member(A, "technician"), await member(A, "coordinator")];
    const id = await publish(A, { template: "purchase_request" });
    const c = (await post(t1.auth, `flows/${id}/start`, { data: order(10) }).expect(201)).body;
    for (const p of [t1, coord, A]) expect((await get(p.auth, "flows/instances?kind=process")).items).toHaveLength(1);
    expect((await get(t2.auth, "flows/instances")).items).toEqual([]);
    expect(await get(t2.auth, "flows/tasks?scope=all")).toEqual([]);
    await request(server).get(`/v1/flows/instances/${c.instanceId}`).set(t2.auth).expect(404);
    const t = await task(A, c.instanceId);
    await request(server).get(`/v1/flows/tasks/${t.id}`).set(t2.auth).expect(404);
    for (const path of [`flows/instances/${c.instanceId}`, `flows/tasks/${t.id}`, `flows/${id}/start`]) await request(server).get(`/v1/${path}`).set(B.auth).expect(404);
    await post(B.auth, `flows/${id}/start`, { data: order(10) }).expect(404);
    // Numeração é de cada organização.
    const other = await publish(B, { template: "purchase_request" });
    expect((await post(B.auth, `flows/${other}/start`, { data: order(10) }).expect(201)).body.number).toBe(1);
  });

  it("pessoa e empresa são da organização, e recusar dispensa o formulário", async () => {
    const A = await signup("Processo ref A"), B = await signup("Processo ref B");
    const client = (await post(A.auth, "clients", { name: "Cliente X" }).expect(201)).body;
    const xml = buildBpmn({ id: "p", name: "P", nodes: [
      { id: "S", kind: "start", at: [0, 0], trigger: "form.submitted", config: { title: "{{data.empresa.name}}", form: [{ key: "quem", label: "Quem", type: "person" }, { key: "empresa", label: "Empresa", type: "client", required: true }] } },
      { id: "T", kind: "task", at: [1, 0], config: { assignee: "starter", form: [{ key: "obs", label: "Obs", type: "text", required: true }], outcomes: [{ key: "ok", label: "Ok" }, { key: "no", label: "Recusar", optionalForm: true }] } },
      { id: "E", kind: "end", at: [2, 0] }], flows: [{ from: "S", to: "T" }, { from: "T", to: "E" }] });
    const id = await publish(A, { name: "Ref", xml, kind: "process" });
    expect((await post(A.auth, `flows/${id}/start`, { data: { quem: B.id, empresa: client.id } }).expect(422)).body.errors).toEqual([{ field: "quem", code: "invalid" }]);
    const c = (await post(A.auth, `flows/${id}/start`, { data: { quem: A.id, empresa: client.id } }).expect(201)).body;
    expect(c.title).toBe("Cliente X");
    const t = await task(A, c.instanceId);
    expect((await get(A.auth, `flows/tasks/${t.id}`)).data).toEqual({ quem: { id: A.id, name: "Admin" }, empresa: { id: client.id, name: "Cliente X" } });
    await post(A.auth, `flows/tasks/${t.id}/complete`, { outcome: "ok" }).expect(422);
    await post(A.auth, `flows/tasks/${t.id}/complete`, { outcome: "no" }).expect(200);
    expect(await get(A.auth, `flows/instances/${c.instanceId}`)).toMatchObject({ status: "completed" });
  });

  it("processo não roda como automação, e vice-versa; pausado não inicia", async () => {
    const A = await signup("Processo tipo");
    const id = await publish(A, { template: "process_blank" });
    const ticket = (await post(A.auth, "tickets", { subject: "x" }).expect(201)).body;
    expect((await post(A.auth, `flows/${id}/run`, { ticketId: ticket.id }).expect(409)).body.code).toBe("form_only");
    const auto = await publish(A, { template: "blank" });
    await post(A.auth, `flows/${auto}/start`, { data: {} }).expect(404);
    const wrong = (await post(A.auth, "flows", { name: "x", kind: "automation", xml: (await get(A.auth, `flows/${id}`)).draftXml }).expect(201)).body;
    expect((await post(A.auth, `flows/${wrong.id}/publish`, { rev: 1 }).expect(422)).body.issues).toEqual([{ code: "wrong_trigger", nodeId: "Start" }]);
    await post(A.auth, `flows/${id}/pause`).expect(200);
    expect((await post(A.auth, `flows/${id}/start`, { data: { assunto: "x" } }).expect(409)).body.code).toBe("flow_not_active");
    expect((await get(A.auth, "flows/templates?kind=process")).map((t: { key: string }) => t.key)).toEqual(["process_blank", "purchase_request", "client_onboarding", "proposal_approval", "sap_b1_golive"]);
  });
});

describe("raias, repasse e arquivos", () => {
  const lanes = (team: string, extra: object = {}) => buildBpmn({ id: "p", name: "P",
    lanes: [{ id: "L1", name: "Pede", rows: 1, assignee: "starter" }, { id: "L2", name: "Financeiro", rows: 1, assignee: team }],
    nodes: [{ id: "S", kind: "start", at: [0, 0], trigger: "form.submitted", config: { form: [{ key: "nota", label: "Nota", type: "file", required: true }] } },
      { id: "T", kind: "task", at: [1, 1], name: "Conferir", config: { assignee: "lane", ...extra } }, { id: "E", kind: "end", at: [2, 1] }],
    flows: [{ from: "S", to: "T" }, { from: "T", to: "E" }] });
  const upload = (a: Auth, name = "nota fiscal.pdf", body = "conteúdo") => request(server).post(`/v1/flows/files?name=${encodeURIComponent(name)}`).set(a).set("Content-Type", "application/octet-stream").set("x-file-type", "application/pdf").send(Buffer.from(body));
  const fetch = (a: Auth, id: string) => request(server).get(`/v1/flows/files/${id}`).set(a).buffer(true).parse((res, cb) => { const d: Buffer[] = []; res.on("data", (x: Buffer) => d.push(x)); res.on("end", () => cb(null, Buffer.concat(d))); });
  async function team(o: Org, people: Person[]) {
    const id = (await post(o.auth, "teams", { name: `Equipe ${randomUUID()}` }).expect(201)).body.id as string;
    for (const p of people) await owner`INSERT INTO team_members (tenant_id, team_id, identity_id) VALUES (${o.tenantId}, ${id}, ${p.id})`;
    return id;
  }

  it("tarefa cai para a equipe da raia; quem é dela assume, repassa, e o histórico registra", async () => {
    const A = await signup("Raia A");
    const [asker, ana, bia, fora] = [await member(A, "technician"), await member(A, "technician"), await member(A, "technician"), await member(A, "technician")];
    const fin = await team(A, [ana, bia]);
    const id = await publish(A, { name: "Conferência", kind: "process", xml: lanes(`team:${fin}`) });
    const nota = (await upload(asker.auth).expect(201)).body;
    const c = (await post(asker.auth, `flows/${id}/start`, { data: { nota: [nota.id] } }).expect(201)).body;
    for (const p of [ana, bia]) {
      expect(await get(p.auth, "flows/tasks")).toMatchObject([{ name: "Conferir", assigneeTeamId: fin, canComplete: true, canReassign: true }]);
      expect((await get(p.auth, "notifications")).items).toMatchObject([{ kind: "flow.task" }]);
    }
    expect(await get(fora.auth, "flows/tasks?scope=all")).toEqual([]);
    const t = (await get(ana.auth, "flows/tasks"))[0];
    await post(fora.auth, `flows/tasks/${t.id}/reassign`, { to: "me" }).expect(404);
    expect(await get(asker.auth, `flows/tasks/${t.id}`)).toMatchObject({ canComplete: false, canReassign: false }); // acompanha, mas não decide
    await post(asker.auth, `flows/tasks/${t.id}/reassign`, { to: "me" }).expect(403);
    await post(ana.auth, `flows/tasks/${t.id}/reassign`, { to: "me" }).expect(200);
    expect(await get(bia.auth, "flows/tasks")).toEqual([]);
    expect((await post(ana.auth, `flows/tasks/${t.id}/reassign`, { to: randomUUID() }).expect(400)).body.code).toBe("invalid_assignee");
    await post(ana.auth, `flows/tasks/${t.id}/reassign`, { to: bia.id, comment: "Saio de férias" }).expect(200);
    await post(ana.auth, `flows/tasks/${t.id}/complete`, {}).expect(403);
    await request(server).get(`/v1/flows/instances/${c.instanceId}`).set(ana.auth).expect(200); // agiu no caso, continua acompanhando
    expect((await get(bia.auth, "notifications")).items[0]).toMatchObject({ kind: "flow.task", body: "Saio de férias" });
    await post(bia.auth, `flows/tasks/${t.id}/complete`, { comment: "ok" }).expect(200);
    expect(await get(bia.auth, "flows/tasks?scope=done")).toMatchObject([{ id: t.id, canComplete: false, canReassign: false, caseTitle: "Conferência" }]);
    expect(await get(ana.auth, "flows/tasks?scope=done")).toEqual([]);
    const steps = (await get(A.auth, `flows/instances/${c.instanceId}`)).steps.filter((s: { event: string }) => s.event === "reassigned");
    expect(steps.map((s: { detail: { to: string } }) => s.detail.to)).toEqual(["Pessoa technician", "Pessoa technician"]);
    const audit = await owner`SELECT 1 FROM audit_events WHERE tenant_id = ${A.tenantId} AND action = 'flow.task_reassigned'`;
    expect(audit).toHaveLength(2);
  });

  it("equipe vazia não deixa tarefa sem dono, e quem pediu não decide quando o desenho proíbe", async () => {
    const A = await signup("Raia B");
    const boss = await member(A, "manager");
    const id = await publish(A, { name: "Vazia", kind: "process", xml: lanes(`team:${await team(A, [])}`, { notStarter: true }) });
    const nota = (await upload(A.auth).expect(201)).body;
    const c = (await post(A.auth, `flows/${id}/start`, { data: { nota: [nota] } }).expect(201)).body;
    const t = await task(A, c.instanceId);
    expect(t).toMatchObject({ assigneeRole: "coordinator", ownRequest: true, canComplete: false });
    expect((await post(A.auth, `flows/tasks/${t.id}/complete`, {}).expect(403)).body.code).toBe("own_request");
    expect((await post(A.auth, `flows/tasks/${t.id}/reassign`, { to: "me" }).expect(409)).body.code).toBe("own_request");
    await post(boss.auth, `flows/tasks/${t.id}/complete`, {}).expect(200);
    const solo = await publish(A, { name: "Solo", kind: "process", xml: lanes("starter", { notStarter: true }) });
    const s = (await post(A.auth, `flows/${solo}/start`, { data: { nota: [(await upload(A.auth)).body.id] } }).expect(201)).body;
    expect(await task(A, s.instanceId)).toMatchObject({ assigneeRole: "manager", assigneeId: null });
  });

  it("raia sem dono ou com equipe de outra organização não publica", async () => {
    const A = await signup("Raia C"), B = await signup("Raia D");
    const f = (await post(A.auth, "flows", { name: "x", kind: "process", xml: lanes(`team:${await team(B, [])}`) }).expect(201)).body;
    expect((await post(A.auth, `flows/${f.id}/publish`, { rev: 1 }).expect(422)).body.issues).toEqual([{ code: "unknown_reference", nodeId: "L2", detail: "team" }]);
  });

  it("arquivo só abre para quem vê o caso e não entra em caso de outra pessoa", async () => {
    const A = await signup("Arquivo A"), B = await signup("Arquivo B");
    const [t1, t2] = [await member(A, "technician"), await member(A, "technician")];
    const id = await publish(A, { name: "Arquivo", kind: "process", xml: lanes("manager") });
    const file = (await upload(t1.auth).expect(201)).body;
    expect(file).toMatchObject({ name: "nota fiscal.pdf", size: 9 });
    for (const p of [t2, A, B]) await fetch(p.auth, file.id).expect(404); // ainda é rascunho de quem enviou
    expect((await post(t2.auth, `flows/${id}/start`, { data: { nota: [file.id] } }).expect(422)).body.errors).toEqual([{ field: "nota", code: "invalid" }]);
    await post(t1.auth, `flows/${id}/start`, { data: { nota: [file.id] } }).expect(201);
    for (const p of [t2, B]) await fetch(p.auth, file.id).expect(404);
    const r = await fetch(A.auth, file.id).expect(200);
    expect((r.body as Buffer).toString()).toBe("conteúdo");
    expect(r.headers["content-disposition"]).toBe("attachment; filename*=UTF-8''nota%20fiscal.pdf");
    // O mesmo arquivo não serve para abrir um segundo caso.
    await post(t1.auth, `flows/${id}/start`, { data: { nota: [file.id] } }).expect(422);
    await request(server).post("/v1/flows/files?name=x").set(A.auth).send({ a: 1 }).expect(400);
  });
});

describe("acompanhamento e gargalos", () => {
  it("mostra etapa, dono e atraso, busca casos e aponta a etapa que segura o processo", async () => {
    const A = await signup("Painel A"), B = await signup("Painel B");
    const tech = await member(A, "technician");
    const id = await publish(A, { template: "purchase_request" });
    const open = async (assunto: string) => (await post(tech.auth, `flows/${id}/start`, { data: { ...order(100), assunto } }).expect(201)).body.instanceId as string;
    const [done, late, fresh] = [await open("Cadeira 100%"), await open("Monitor"), await open("Teclado")];
    // O primeiro levou 2 dias na aprovação e meia hora na compra; o segundo está 3 horas atrasado.
    await post(A.auth, `flows/tasks/${(await task(A, done)).id}/complete`, { outcome: "approved" }).expect(200);
    await drain();
    await post(A.auth, `flows/tasks/${(await task(A, done)).id}/complete`, { data: { fornecedor: "X", numero_pedido: "1" } }).expect(200);
    await drain();
    await owner`UPDATE flow_jobs SET created_at = finished_at - interval '2 days', due_at = finished_at - interval '1 day' WHERE instance_id = ${done} AND node_name = 'Aprovação do gestor'`;
    await owner`UPDATE flow_jobs SET created_at = finished_at - interval '30 minutes' WHERE instance_id = ${done} AND node_name = 'Fazer a compra'`;
    await owner`UPDATE flow_instances SET started_at = finished_at - interval '2 days' WHERE id = ${done}`;
    await owner`UPDATE flow_jobs SET created_at = now() - interval '11 hours', due_at = now() - interval '3 hours' WHERE instance_id = ${late}`;

    const list = (q: string, p: Person = A) => get(p.auth, `flows/instances?kind=process&${q}`).then((r) => r.items.map((x: { id: string }) => x.id));
    const row = (await get(A.auth, "flows/instances?kind=process&late=true")).items;
    expect(row).toMatchObject([{ id: late, waitingOn: [{ name: "Aprovação do gestor", role: "manager", owner: null }] }]);
    expect(Date.parse(row[0].waitingOn[0].dueAt)).toBeLessThan(Date.now());
    expect(await list("q=%23" + 3)).toEqual([fresh]);
    expect(await list("q=100%25")).toEqual([done]); // o % é texto, não curinga
    expect(await list("q=pessoa%20tech")).toEqual([fresh, late, done]);
    expect(await list("q=nada")).toEqual([]);

    const p = await get(A.auth, `flows/${id}/insights?days=7`);
    expect(p).toMatchObject({ open: 2, late: 1, failed: 0, started: 3, completed: 1, avg: 172800, prevCompleted: 0, slowest: { name: "Aprovação do gestor", open: 2 } });
    expect(p.xml).toContain("bpmn");
    const step = (n: string) => p.steps.find((s: { name: string }) => s.name === n);
    expect(step("Aprovação do gestor")).toMatchObject({ kind: "task", open: 2, late: 1, done: 1, doneLate: 1, avg: 172800 });
    expect(step("Fazer a compra")).toMatchObject({ open: 0, late: 0, done: 1, doneLate: 0, avg: 1800, oldest: null });
    expect(p.steps.reduce((n: number, s: { share: number }) => n + s.share, 0)).toBeCloseTo(1);
    expect(p.owners).toMatchObject([{ name: null, role: "manager", team: false, open: 2, late: 1 }]);
    expect((await get(A.auth, "flows/insights")).items).toMatchObject([{ id, open: 2, late: 1, completed: 1, slowest: { name: "Aprovação do gestor" } }]);

    // Só quem distribui o trabalho vê, e só da própria organização.
    await request(server).get("/v1/flows/insights").set(tech.auth).expect(403);
    await request(server).get(`/v1/flows/${id}/insights`).set(tech.auth).expect(403);
    await request(server).get(`/v1/flows/${id}/insights`).set(B.auth).expect(404);
    expect((await get(B.auth, "flows/insights")).items).toEqual([]);
  });
});
