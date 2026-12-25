import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";

let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
const PASS = "senha-muito-segura-123";
type Auth = Record<string, string>;
type Row = { id: string; name: string; baseType: string };

beforeAll(async () => {
  const { createApp } = await import("../dist/app.factory.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
});
afterAll(async () => { await app?.close(); });

const get = async (a: Auth, path: string) => (await request(http).get(`/v1/${path}`).set(a).expect(200)).body;
const post = async (a: Auth, path: string, body: object, status = 201) => (await request(http).post(`/v1/${path}`).set(a).send(body).expect(status)).body;
const put = async (a: Auth, path: string, body: object, status = 200) => (await request(http).put(`/v1/${path}`).set(a).send(body).expect(status)).body;
async function signup(tenantName: string) {
  const b = await post({}, "auth/signup", { tenantName, name: "Admin", email: `cl-${randomUUID()}@test.axion`, password: PASS });
  return { Authorization: `Bearer ${b.token}` };
}
async function requester(a: Auth) {
  const client = (await post(a, "clients", { name: `Cliente ${randomUUID().slice(0, 6)}` })).id;
  const contact = (await post(a, `clients/${client}/contacts`, { name: "Ana", email: `ana-${randomUUID()}@acme.com` })).id;
  const inv = await post(a, `contacts/${contact}/portal-invite`, {});
  return { Authorization: `Bearer ${(await post({}, `auth/invitations/${inv.token}/accept`, { name: "Ana", password: PASS })).token}` };
}

describe("classificação do chamado: tipo, categoria, serviço e item", () => {
  let A: Auth, B: Auth, C: Auth;
  let sap = "", compras = "", pedido = "", n2 = "", problema = "", requisicao = "";

  beforeAll(async () => {
    A = await signup("Classifica A"); B = await signup("Classifica B"); C = await requester(A);
    n2 = (await post(A, "teams", { name: "SAP N2" })).id;
    sap = (await post(A, "categories", { name: "SAP", defaultTeamId: n2 })).id;
    compras = (await post(A, "categories", { name: "Compras", parentId: sap })).id;
    pedido = (await post(A, "categories", { name: "Pedido", parentId: compras })).id;
    const types: Row[] = await get(A, "ticket-types");
    expect(types.map((t) => t.name)).toEqual(["Problema", "Requisição", "Dúvida", "Mudança", "Causa raiz"]);
    problema = types[0]!.id; requisicao = types[1]!.id;
  });

  it("no portal, o cliente classifica e o chamado cai na fila do time da categoria", async () => {
    const o = await get(C, "portal/ticket-options");
    expect(o.types.map((t: Row) => t.name)).toEqual(["Problema", "Requisição"]);
    expect(o.categories).toHaveLength(3);
    expect(Object.keys(o.categories[0]).sort()).toEqual(["id", "name", "parentId"]); // nada da operação interna
    const { id } = await post(C, "portal/tickets", { subject: "Liberar alçada", typeId: requisicao, categoryId: compras });
    expect(await get(A, `tickets/${id}`)).toMatchObject({ type: "service_request", typeId: requisicao, typeName: "Requisição", categoryId: compras, category: { name: "SAP › Compras" }, teamId: n2 });
    expect(await get(C, `portal/tickets/${id}`)).toMatchObject({ typeName: "Requisição", categoryName: "SAP › Compras" });
    const row = (await get(A, "tickets")).items.find((t: Row) => t.id === id);
    expect(row).toMatchObject({ typeName: "Requisição", categoryName: "SAP › Compras" });
  });

  it("sem saber classificar, o cliente abre assim mesmo", async () => {
    const { id } = await post(C, "portal/tickets", { subject: "Não sei o que houve" });
    expect(await get(A, `tickets/${id}`)).toMatchObject({ type: "incident", typeName: "Problema", categoryId: null, teamId: null });
  });

  it("tipo só da equipe e categoria fora de uso não entram pelo portal", async () => {
    const melhoria = (await post(A, "ticket-types", { name: "Melhoria", baseType: "change", portal: false })).id;
    const portal = (await post(A, "categories", { name: "Portal" })).id;
    const acesso = (await post(A, "categories", { name: "Acesso", parentId: portal })).id;
    await put(A, `categories/${portal}`, { name: "Portal", active: false });
    const o = await get(C, "portal/ticket-options");
    expect(o.types.some((t: Row) => t.id === melhoria)).toBe(false);
    expect(o.categories.some((c: Row) => c.id === acesso)).toBe(false); // o pai desativado leva o serviço junto
    expect((await post(C, "portal/tickets", { subject: "Tentativa", typeId: melhoria }, 400)).field).toBe("typeId");
    expect((await post(C, "portal/tickets", { subject: "Tentativa", categoryId: acesso }, 400)).field).toBe("categoryId");
    const { id } = await post(A, "tickets", { subject: "Pela equipe", typeId: melhoria });
    expect(await get(A, `tickets/${id}`)).toMatchObject({ type: "change", typeName: "Melhoria" });
  });

  it("trocar o tipo mantém os dois nomes coerentes, pelos dois caminhos", async () => {
    const { id } = await post(A, "tickets", { subject: "Troca", typeId: problema });
    await post(A, `tickets/${id}/assume`, {}, 200);
    const patch = async (body: object) => {
      const { version } = await get(A, `tickets/${id}`);
      await request(http).patch(`/v1/tickets/${id}`).set(A).send({ version, ...body }).expect(200);
      return get(A, `tickets/${id}`);
    };
    expect(await patch({ typeId: requisicao })).toMatchObject({ type: "service_request", typeName: "Requisição" });
    expect(await patch({ type: "incident" })).toMatchObject({ type: "incident", typeId: problema });
    expect(await patch({ type: "question" })).toMatchObject({ type: "question", typeName: "Dúvida" });
    expect(await patch({ typeId: problema })).toMatchObject({ type: "incident", typeId: problema });
    expect(await patch({ typeId: problema })).toMatchObject({ type: "incident", typeId: problema });
  });

  it("sem tipo ativo para o comportamento, o chamado fica sem tipo e as telas ainda sabem o do sistema", async () => {
    const duvida = (await get(A, "ticket-types") as Row[]).find((t) => t.name === "Dúvida")!;
    await put(A, `ticket-types/${duvida.id}`, { name: "Dúvida", baseType: "question", portal: false, active: false });
    const { id } = await post(A, "tickets", { subject: "Como emito a nota?", type: "question" });
    expect(await get(A, `tickets/${id}`)).toMatchObject({ type: "question", typeId: null, typeName: null });
    expect((await get(A, "tickets")).items.find((t: Row) => t.id === id)).toMatchObject({ type: "question", typeName: null });
    await put(A, `ticket-types/${duvida.id}`, { name: "Dúvida", baseType: "question", portal: false, active: true });
  });

  it("time do nível mais específico vence, e o escolhido por quem abre vence todos", async () => {
    const n3 = (await post(A, "teams", { name: "SAP N3" })).id;
    const vendas = (await post(A, "categories", { name: "Vendas", parentId: sap, defaultTeamId: n3 })).id;
    const a = await post(A, "tickets", { subject: "x", categoryId: vendas });
    expect((await get(A, `tickets/${a.id}`)).teamId).toBe(n3);
    const b = await post(A, "tickets", { subject: "x", categoryId: vendas, teamId: n2 });
    expect((await get(A, `tickets/${b.id}`)).teamId).toBe(n2);
  });

  it("a árvore tem cinco níveis, sem ciclo e sem pai de outra organização", async () => {
    const quarto = (await post(A, "categories", { name: "Quarto", parentId: pedido })).id;
    const quinto = (await post(A, "categories", { name: "Quinto", parentId: quarto })).id;
    expect((await post(A, "categories", { name: "Sexto", parentId: quinto }, 400)).code).toBe("too_many_levels");
    // O caminho completo aparece no chamado, do mais geral ao mais específico.
    const fundo = await post(A, "tickets", { subject: "fundo", categoryId: quinto });
    expect((await get(A, `tickets/${fundo.id}`)).category.name).toMatch(/^SAP › .+ › Quarto › Quinto$/);
    expect((await put(A, `categories/${sap}`, { name: "SAP", parentId: pedido }, 400)).code).toBe("category_cycle");
    const infra = (await post(A, "categories", { name: "Infra" })).id;
    // Compras tem um nível abaixo: ainda cabe em Infra, mas SAP inteiro não.
    expect((await put(A, `categories/${sap}`, { name: "SAP", parentId: infra, defaultTeamId: n2 }, 400)).code).toBe("too_many_levels");
    const outra = (await post(B, "categories", { name: "SAP" })).id;
    expect((await post(A, "categories", { name: "Invasora", parentId: outra }, 400)).code).toBe("invalid_reference");
    await post(A, "categories", { name: "Compras", parentId: sap }, 409);
    await post(A, "categories", { name: "Compras", parentId: infra }); // mesmo nome em outra categoria pode
  });

  it("cadastro é da equipe de gestão e de uma organização só", async () => {
    await post(C, "ticket-types", { name: "Hack", baseType: "incident" }, 403);
    await request(http).get("/v1/ticket-types").set(C).expect(403);
    await request(http).get("/v1/portal/ticket-options").set(A).expect(403);
    await put(B, `ticket-types/${problema}`, { name: "Meu", baseType: "incident" }, 404);
    await post(B, "tickets", { subject: "x", typeId: problema }, 400);
    await post(A, "ticket-types", { name: "problema", baseType: "incident" }, 409);
  });

  it("tipo desativado some da abertura e continua no chamado antigo", async () => {
    const id = (await post(A, "ticket-types", { name: "Projeto", baseType: "change" })).id;
    const t = await post(A, "tickets", { subject: "antigo", typeId: id });
    await put(A, `ticket-types/${id}`, { name: "Projeto", baseType: "change", active: false });
    await post(A, "tickets", { subject: "novo", typeId: id }, 400);
    expect((await get(A, `tickets/${t.id}`)).typeName).toBe("Projeto");
  });
});
