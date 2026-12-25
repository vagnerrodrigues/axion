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
  const r = await request(server).post("/v1/auth/signup").send({ tenantName: name, name: "Admin", email: `fo-${randomUUID()}@test.axion`, password: "senha-muito-segura-123" }).expect(201);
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
const patch = (a: Auth, path: string, body: object) => request(server).patch(`/v1/${path}`).set(a).send(body);
const drain = async () => { for (let i = 0; i < 50 && (await worker.runOnce()); i++); };
const task = async (p: Person, instanceId: string) => (await get(p.auth, `flows/tasks?instanceId=${instanceId}&scope=all`))[0];
const upload = async (a: Auth, name: string) => (await request(server).post(`/v1/flows/files?name=${name}`).set(a).set("Content-Type", "application/octet-stream").send(Buffer.from(name)).expect(201)).body.id as string;

const text = (key: string, more: object = {}) => ({ key, label: key, type: "text", ...more });
async function make(o: Org, body: { template?: string; name?: string; spec?: object }) {
  const f = (await post(o.auth, "forms", { template: body.template, name: body.name }).expect(201)).body;
  let rev = f.rev;
  if (body.spec) rev = (await patch(o.auth, `forms/${f.id}`, { rev, spec: body.spec }).expect(200)).body.rev;
  const p = await post(o.auth, `forms/${f.id}/publish`, { rev });
  expect(p.status, JSON.stringify(p.body)).toBe(200);
  return f.id as string;
}
const revise = async (o: Org, id: string, change: (spec: Record<string, unknown>) => object) => {
  const f = await get(o.auth, `forms/${id}`);
  const r = (await patch(o.auth, `forms/${id}`, { rev: f.rev, spec: change(f.draft) }).expect(200)).body;
  return post(o.auth, `forms/${id}/publish`, { rev: r.rev });
};

beforeAll(async () => {
  const { createApp } = await import("../dist/app.factory.js");
  const { FlowWorker } = await import("../dist/flow/flow.worker.js");
  app = await createApp(); await app.init();
  server = app.getHttpServer();
  worker = app.get(FlowWorker, { strict: false });
});
afterAll(async () => { await app?.close(); await owner.end(); });

describe("biblioteca de formulários", () => {
  it("cria de um modelo, publica versões e só a gestão desenha", async () => {
    const A = await signup("Forms A"), B = await signup("Forms B");
    const tech = await member(A, "technician");
    expect((await get(A.auth, "forms/templates?locale=en")).map((t: { key: string }) => t.key)).toEqual(["blank", "supplier", "equipment", "expense"]);
    const blank = (await post(A.auth, "forms", { name: "Vazio" }).expect(201)).body;
    expect((await post(A.auth, `forms/${blank.id}/publish`, { rev: 1 }).expect(422)).body).toMatchObject({ code: "form_not_ready", issues: [{ code: "form_empty" }] });
    expect(await get(tech.auth, "forms")).toEqual([]); // rascunho não aparece para quem preenche
    await request(server).get(`/v1/forms/${blank.id}`).set(tech.auth).expect(404);
    await post(tech.auth, "forms", { name: "x" }).expect(403);
    await patch(tech.auth, `forms/${blank.id}`, { rev: 1, name: "x" }).expect(403);

    const id = await make(A, { template: "equipment" });
    await request(server).get(`/v1/forms/${id}`).set(B.auth).expect(404);
    await post(B.auth, `forms/${id}/records`, { data: {} }).expect(404);
    expect(await get(tech.auth, "forms")).toMatchObject([{ id, version: 1, keepRecords: true, approval: false, records: 0 }]);
    const seen = await get(tech.auth, `forms/${id}`);
    expect(seen.draft).toBeUndefined();
    expect(seen.can).toEqual({ design: false, export: false, archive: false });

    // Rascunho não muda o que vale; publicar igual não cria versão; quem salvou por cima do outro é avisado.
    await patch(A.auth, `forms/${id}`, { rev: 1, name: "x" }).expect(409);
    let f = await get(A.auth, `forms/${id}`);
    expect(f.hasUnpublishedChanges).toBe(false);
    expect((await post(A.auth, `forms/${id}/publish`, { rev: f.rev }).expect(200)).body.version).toBe(1);
    expect((await revise(A, id, (s) => ({ ...s, fields: [...(s.fields as object[]), text("serie")] }))).body.version).toBe(2);
    f = await get(A.auth, `forms/${id}`);
    expect(f.versions.map((v: { version: number }) => v.version)).toEqual([2, 1]);
    expect(f.spec.fields.at(-1).key).toBe("serie");
  });

  it("formulário publicado vira o início de um processo novo", async () => {
    const A = await signup("Forms P"), B = await signup("Forms Q");
    const draft = (await post(A.auth, "forms", { name: "Visita técnica" }).expect(201)).body;
    await post(A.auth, "flows", { formId: draft.id }).expect(404); // rascunho ainda não serve
    const id = await make(A, { name: "Pedido de acesso", spec: { fields: [{ key: "cnpj", label: "CNPJ", type: "text", required: true }], keepRecords: false } });
    await post(B.auth, "flows", { formId: id }).expect(404);
    const f = (await post(A.auth, "flows", { formId: id, locale: "pt-BR" }).expect(201)).body;
    expect(await get(A.auth, `flows/${f.id}`)).toMatchObject({ name: "Pedido de acesso", kind: "process", status: "draft", issues: [] });
    await post(A.auth, `flows/${f.id}/publish`, { rev: f.rev }).expect(200);
    expect((await post(A.auth, `flows/${f.id}/start`, { data: { cnpj: "12.345.678/0001-90" } }).expect(201)).body.title).toBe("12.345.678/0001-90");
    expect((await get(A.auth, `forms/${id}`)).usedBy).toMatchObject([{ kind: "flow", id: f.id, name: "Pedido de acesso" }]);
  });

  it("cadastro sem aprovação: grava, busca, corrige com histórico, não repete, arquiva e exporta", async () => {
    const A = await signup("Forms C");
    const tech = await member(A, "technician"), other = await member(A, "technician");
    const id = await make(A, { template: "equipment" });
    expect((await post(tech.auth, `forms/${id}/records`, { data: { nome: "Dell", hacker: 1 } }).expect(422)).body.errors).toEqual([{ field: "hacker", code: "unknown" }, { field: "patrimonio", code: "required" }]);
    const r = (await post(tech.auth, `forms/${id}/records`, { data: { nome: "Notebook Dell", patrimonio: "PT 001", responsavel: tech.id, valor: 4500.5 } }).expect(201)).body;
    expect(r).toMatchObject({ pending: false, number: 1, title: "Notebook Dell" });
    expect((await post(tech.auth, `forms/${id}/records`, { data: { nome: "Outro", patrimonio: "pt  001" } }).expect(409)).body).toMatchObject({ code: "duplicate_record", record: { id: r.recordId, number: 1 } });
    await post(other.auth, `forms/${id}/records`, { data: { nome: "=cmd()", patrimonio: "2" } }).expect(201);

    expect((await get(A.auth, `forms/${id}/records`)).items.map((x: { number: number }) => x.number)).toEqual([2, 1]);
    for (const q of ["pessoa tech", "pt 001", "%231", "NOTEBOOK"]) expect((await get(A.auth, `forms/${id}/records?q=${q}`)).items.map((x: { number: number }) => x.number), q).toEqual([1]);
    expect((await get(A.auth, `forms/${id}/records?q=${encodeURIComponent("%")}`)).total).toBe(0);
    expect(await get(A.auth, `forms/${id}/options?q=dell`)).toEqual([{ id: r.recordId, number: 1, name: "Notebook Dell" }]);

    // Quem não criou nem cuida dos cadastros só vê.
    let d = await get(other.auth, `forms/records/${r.recordId}`);
    expect(d.can).toEqual({ edit: false, archive: false });
    const data = { ...d.data, responsavel: tech.id, valor: 4000 };
    await patch(other.auth, `forms/records/${r.recordId}`, { rev: 1, data }).expect(403);
    await patch(tech.auth, `forms/records/${r.recordId}`, { rev: 1, data }).expect(200);
    expect((await patch(tech.auth, `forms/records/${r.recordId}`, { rev: 1, data }).expect(409)).body.code).toBe("version_conflict");
    expect((await patch(tech.auth, `forms/records/${r.recordId}`, { rev: 2, data }).expect(409)).body.code).toBe("nothing_changed");
    d = await get(A.auth, `forms/records/${r.recordId}`);
    expect(d.history).toMatchObject([{ event: "updated", by: "Pessoa technician", changes: { valor: [4500.5, 4000] } }, { event: "created" }]);

    const csv = await request(server).get(`/v1/forms/${id}/records.csv?locale=pt-BR`).set(A.auth).expect(200);
    expect(csv.text).toContain("Número;Equipamento;Patrimônio");
    expect(csv.text).toContain("1;Notebook Dell;PT 001;Pessoa technician;;;4000;");
    expect(csv.text).toContain("'=cmd()"); // o Excel não executa
    await request(server).get(`/v1/forms/${id}/records.csv`).set(tech.auth).expect(403);

    await post(tech.auth, `forms/records/${r.recordId}/archive`).expect(403);
    await post(A.auth, `forms/records/${r.recordId}/archive`).expect(200);
    await patch(A.auth, `forms/records/${r.recordId}`, { rev: 3, data }).expect(409);
    await post(A.auth, `forms/${id}/records`, { data: { nome: "Substituto", patrimonio: "PT 001" } }).expect(201);
    expect((await post(A.auth, `forms/records/${r.recordId}/restore`).expect(409)).body.code).toBe("duplicate_record");
    expect((await get(A.auth, `forms/${id}/records?status=archived`)).total).toBe(1);

    // Campo com registros não troca de tipo; campo que saiu segue visível no registro antigo; novo campo único confere o passado.
    expect((await revise(A, id, (s) => ({ ...s, fields: (s.fields as { key: string }[]).map((x) => (x.key === "patrimonio" ? { ...x, type: "number" } : x)) }))).body.issues).toEqual([{ code: "field_type_changed", detail: "Patrimônio" }]);
    expect((await revise(A, id, () => ({ keepRecords: true, fields: [text("nome", { required: true }), text("patrimonio")] }))).status).toBe(200);
    const [two] = (await get(A.auth, `forms/${id}/records?q=%232`)).items;
    expect((await get(A.auth, `forms/records/${two.id}`)).oldFields.map((x: { key: string }) => x.key)).toContain("valor");
    await post(A.auth, `forms/${id}/records`, { data: { nome: "=cmd()" } }).expect(201);
    expect((await revise(A, id, (s) => ({ ...s, uniqueKey: "nome" }))).body.code).toBe("duplicate_record");
  });

  it("ao mesmo tempo, o mesmo valor único entra uma vez só e os números não repetem", async () => {
    const A = await signup("Forms D");
    const id = await make(A, { template: "equipment" });
    const all = await Promise.all([1, 1, 1, 2, 3, 4].map((n) => post(A.auth, `forms/${id}/records`, { data: { nome: `E${n}`, patrimonio: String(n) } })));
    expect(all.map((r) => r.status).sort()).toEqual([201, 201, 201, 201, 409, 409]);
    expect((await get(A.auth, `forms/${id}/records`)).items.map((x: { number: number }) => x.number)).toEqual([4, 3, 2, 1]);
  });

  it("com aprovação: só vale depois do ok; devolve, recusa e propõe mudança mostrando o que muda", async () => {
    const A = await signup("Forms E");
    const tech = await member(A, "technician"), other = await member(A, "technician");
    const id = await make(A, { template: "supplier" });
    const doc = await upload(tech.auth, "contrato.pdf");
    const base = { razao_social: "ACME Ltda", documento: "11.222", documentos: [doc] };
    const s = (await post(tech.auth, `forms/${id}/records`, { data: base }).expect(201)).body;
    expect(s).toMatchObject({ pending: true, number: 1, title: "ACME Ltda" });
    expect((await get(A.auth, `forms/${id}/records`)).total).toBe(0);
    expect(await get(A.auth, "forms")).toMatchObject([{ approval: true, pending: 1, records: 0 }]);

    let t = await task(A, s.instanceId);
    expect(t).toMatchObject({ name: "Aprovar: Fornecedores", canComplete: true });
    await post(tech.auth, `flows/tasks/${t.id}/complete`, { outcome: "approved" }).expect(403);
    await post(A.auth, `flows/tasks/${t.id}/complete`, { outcome: "returned", comment: "Falta o telefone" }).expect(200);
    t = await task(tech, s.instanceId);
    await post(tech.auth, `flows/tasks/${t.id}/complete`, { data: { ...base, telefone: "11 99999-0000" } }).expect(200);
    t = await task(A, s.instanceId);
    await post(A.auth, `flows/tasks/${t.id}/complete`, { outcome: "approved" }).expect(200);
    await drain();
    const { items: [rec] } = await get(A.auth, `forms/${id}/records`);
    expect(rec).toMatchObject({ number: 1, title: "ACME Ltda", createdBy: "Pessoa technician", data: { telefone: "11 99999-0000", documentos: [{ id: doc, name: "contrato.pdf" }] } });
    expect(await get(tech.auth, `flows/instances/${s.instanceId}`)).toMatchObject({ status: "completed", record: { id: rec.id, change: false } });
    await request(server).get(`/v1/flows/files/${doc}`).set(other.auth).expect(200); // vê o registro, baixa o arquivo
    expect((await get(tech.auth, "notifications")).items.map((n: { title: string }) => n.title)).toContain("Aprovado: ACME Ltda");
    expect((await post(tech.auth, `forms/${id}/records`, { data: { ...base, documentos: [] } }).expect(409)).body.code).toBe("duplicate_record");

    // Mudança: outra pessoa propõe, mantendo o arquivo; uma por vez; o aprovador vê antes e depois.
    const change = { ...base, telefone: "11 99999-0000", categoria: "Software" };
    const c = (await patch(other.auth, `forms/records/${rec.id}`, { rev: 1, data: change }).expect(200)).body;
    expect(c.pending).toBe(true);
    expect((await patch(tech.auth, `forms/records/${rec.id}`, { rev: 1, data: { ...change, categoria: "Hardware" } }).expect(409)).body.code).toBe("change_pending");
    await post(A.auth, `forms/records/${rec.id}/archive`).expect(409);
    t = await get(A.auth, `flows/tasks/${(await task(A, c.instanceId)).id}`);
    expect(t.record).toMatchObject({ id: rec.id, change: true, changes: { categoria: [null, "Software"] } });
    expect(Object.keys(t.record.changes)).toEqual(["categoria"]);
    await post(A.auth, `flows/tasks/${t.id}/complete`, { outcome: "rejected", comment: "Não" }).expect(200);
    await drain();
    let d = await get(tech.auth, `forms/records/${rec.id}`);
    expect(d).toMatchObject({ rev: 1, change: null, data: { categoria: null }, can: { edit: true } });
    const c2 = (await patch(tech.auth, `forms/records/${rec.id}`, { rev: 1, data: change }).expect(200)).body;
    await post(A.auth, `flows/tasks/${(await task(A, c2.instanceId)).id}/complete`, { outcome: "approved" }).expect(200);
    await drain();
    d = await get(tech.auth, `forms/records/${rec.id}`);
    expect(d).toMatchObject({ rev: 2, data: { categoria: "Software" }, history: [{ event: "updated", instanceId: c2.instanceId, changes: { categoria: [null, "Software"] } }, { event: "created", instanceId: s.instanceId }] });
    expect((await get(A.auth, `forms/${id}/records`)).total).toBe(1);

    // O processo é do formulário: não se edita por fora, e tirar a aprovação aposenta o processo.
    const { flowId } = await get(A.auth, `forms/${id}`);
    const flow = await get(A.auth, `flows/${flowId}`);
    expect((await patch(A.auth, `flows/${flowId}`, { rev: flow.rev, name: "x" }).expect(409)).body.code).toBe("form_managed");
    await request(server).delete(`/v1/flows/${flowId}`).set(A.auth).expect(409);
    const plain = async (approver?: string) => (await revise(A, id, ({ approver: _, ...x }) => ({ ...x, ...(approver ? { approver } : {}) }))).status;
    expect(await plain()).toBe(200);
    expect((await post(tech.auth, `forms/${id}/records`, { data: { razao_social: "Beta", documento: "9" } }).expect(201)).body.pending).toBe(false);
    expect(await plain("coordinator")).toBe(200);
    expect((await get(A.auth, `forms/${id}`)).flowId).toBe(flowId);
    expect((await post(tech.auth, `forms/${id}/records`, { data: { razao_social: "Gama", documento: "10" } }).expect(201)).body.pending).toBe(true);
    expect((await revise(A, id, (x) => ({ ...x, approver: randomUUID() }))).body.issues).toEqual([{ code: "unknown_approver" }]);
  });

  it("cadastro restrito: técnico vê só o que preencheu, na lista, no registro, nas opções e no arquivo", async () => {
    const A = await signup("Forms F");
    const t1 = await member(A, "technician"), t2 = await member(A, "technician"), coord = await member(A, "coordinator");
    const id = await make(A, { name: "Restrito", spec: { fields: [text("nome", { required: true }), { key: "anexo", label: "Anexo", type: "file" }], keepRecords: true, restricted: true } });
    const file = await upload(t1.auth, "salario.pdf");
    const r = (await post(t1.auth, `forms/${id}/records`, { data: { nome: "Meu", anexo: [file] } }).expect(201)).body;
    expect((await get(t1.auth, `forms/${id}/records`)).total).toBe(1);
    expect((await get(coord.auth, `forms/${id}/records`)).total).toBe(1);
    expect((await get(t2.auth, `forms/${id}/records`)).total).toBe(0);
    expect((await get(t2.auth, "forms"))[0].records).toBe(0);
    expect(await get(t2.auth, `forms/${id}/options`)).toEqual([]);
    await request(server).get(`/v1/forms/records/${r.recordId}`).set(t2.auth).expect(404);
    await request(server).get(`/v1/flows/files/${file}`).set(t2.auth).expect(404);
    await request(server).get(`/v1/flows/files/${file}`).set(coord.auth).expect(200);
    // Arquivo de um registro alheio não entra no meu.
    expect((await post(t2.auth, `forms/${id}/records`, { data: { nome: "x", anexo: [file] } }).expect(422)).body.errors).toEqual([{ field: "anexo", code: "invalid" }]);
  });

  it("processo desenhado escolhe um registro e grava em outro cadastro; o que está em uso não some", async () => {
    const A = await signup("Forms G"), B = await signup("Forms H");
    const suppliers = await make(A, { template: "equipment", name: "Fornecedores" });
    const orders = await make(A, { name: "Compras", spec: { keepRecords: true, fields: [text("assunto", { required: true }), { key: "de", label: "De", type: "record", formId: suppliers, required: true }] } });
    const foreign = await make(B, { template: "equipment" });
    const sup = (await post(A.auth, `forms/${suppliers}/records`, { data: { nome: "Dell", patrimonio: "1" } }).expect(201)).body;
    const other = (await post(A.auth, `forms/${orders}/records`, { data: { assunto: "x", de: sup.recordId } }).expect(201)).body;
    const xml = (fields: object[], target = orders) => buildBpmn({ id: "p", name: "Compra", nodes: [
      { id: "S", kind: "start", at: [0, 0], trigger: "form.submitted", config: { title: "{{data.assunto}}", form: fields, library: { formId: orders, version: 1 } } },
      { id: "G", kind: "action", at: [1, 0], action: "record.save", name: "Gravar", config: { formId: target } }, { id: "E", kind: "end", at: [2, 0] },
    ], flows: [{ from: "S", to: "G" }, { from: "G", to: "E" }] });
    const fields = [text("assunto"), { key: "de", label: "De", type: "record", formId: suppliers }, text("extra")];
    const issues = async (x: string) => (await post(A.auth, "flows/validate", { xml: x, kind: "process" }).expect(200)).body.issues;
    expect(await issues(xml([text("assunto")]))).toEqual([{ code: "record_field_missing", nodeId: "G", detail: "De" }]);
    expect(await issues(xml(fields, foreign))).toEqual([{ code: "unknown_reference", nodeId: "G", detail: "registry" }]);
    const f = (await post(A.auth, "flows", { kind: "process", name: "Compra", xml: xml(fields) }).expect(201)).body;
    await post(A.auth, `flows/${f.id}/publish`, { rev: f.rev }).expect(200);
    // Registro de outro cadastro no campo é recusado.
    await post(A.auth, `flows/${f.id}/start`, { data: { assunto: "PC", de: other.recordId } }).expect(422);
    const c = (await post(A.auth, `flows/${f.id}/start`, { data: { assunto: "PC", de: sup.recordId, extra: "não vai" } }).expect(201)).body;
    await drain();
    const { items } = await get(A.auth, `forms/${orders}/records?q=PC`);
    expect(items).toMatchObject([{ number: 2, title: "PC" }]);
    expect(items[0].data).toEqual({ assunto: "PC", de: { id: sup.recordId, name: "Dell" } });
    expect((await get(A.auth, `flows/instances/${c.instanceId}`)).record).toMatchObject({ id: items[0].id });

    expect((await get(A.auth, `forms/${orders}`)).usedBy).toMatchObject([{ kind: "flow", id: f.id }]);
    expect((await get(A.auth, `forms/${suppliers}`)).usedBy.map((u: { kind: string }) => u.kind).sort()).toEqual(["flow", "form"]);
    expect((await request(server).delete(`/v1/forms/${orders}`).set(A.auth).expect(409)).body.code).toBe("form_in_use");
    await request(server).delete(`/v1/flows/${f.id}`).set(A.auth).expect(200);
    await request(server).delete(`/v1/forms/${orders}`).set(A.auth).expect(200);
    await request(server).get(`/v1/forms/${orders}/records`).set(A.auth).expect(404);
    expect(await get(A.auth, "forms?archived=true")).toMatchObject([{ id: orders }]);
    await post(A.auth, `forms/${orders}/restore`).expect(200);
    await post(A.auth, `forms/${orders}/publish`, { rev: (await get(A.auth, `forms/${orders}`)).rev }).expect(200);
    expect((await get(A.auth, `forms/${orders}/records`)).total).toBe(2);
    // A auditoria conta quem mexeu.
    const log = await owner`SELECT DISTINCT action FROM audit_events WHERE tenant_id = ${A.tenantId} AND (action LIKE 'form.%' OR action LIKE 'record.%')`;
    expect(log.map((l) => l.action).sort()).toEqual(["form.archived", "form.created", "form.published", "form.restored", "form.updated", "record.created"]);
  });
});
