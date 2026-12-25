import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import { excerpt, fold, searchNumber, searchWords } from "../src/common/search.js";

let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
type H = Record<string, string>;
const PASS = "senha-muito-segura-123";
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const post = (h: H, path: string, body: object = {}) => request(http).post(`/v1/${path}`).set(h).send(body);
const org = async () => bearer((await post({}, "auth/signup", { tenantName: "Busca", name: "Admin", email: `s-${randomUUID()}@test.axion`, password: PASS }).expect(201)).body.token);

describe("Regras da busca", () => {
  it("número, acento e trecho", () => {
    expect(["3", "#3", "chamado 3", "Ticket #3", "nº 3"].map(searchNumber)).toEqual([3, 3, 3, 3, 3]);
    expect(["3 notas", "nota 3", "35240112345678000190550010000001231"].map(searchNumber)).toEqual([null, null, null]);
    expect(fold("Emissão ÀS")).toBe("emissao as");
    expect(searchWords("  #3  Emissão ")).toEqual(["3", "emissao"]);
    expect(excerpt("A  Rejeição\n539 voltou", "rejeicao")).toBe("A Rejeição 539 voltou");
    expect(excerpt("nada", "x")).toBeNull();
  });
});

describe("Busca de chamados", () => {
  let staff: H, ana: H, bruno: H;
  let nota = "", sap = "", outro = "";
  const portalUser = async (client: string, name: string) => {
    const c = (await post(staff, `clients/${client}/contacts`, { name, email: `${randomUUID()}@acme.com` }).expect(201)).body.id;
    const inv = (await post(staff, `contacts/${c}/portal-invite`).expect(201)).body.token;
    return bearer((await post({}, `auth/invitations/${inv}/accept`, { name, password: PASS }).expect(201)).body.token);
  };
  const mine = async (h: H, q?: string) => (await request(http).get("/v1/portal/tickets").query(q === undefined ? {} : { q }).set(h).expect(200)).body;
  const team = async (q: string, extra: object = {}) => (await request(http).get("/v1/tickets").query({ q, ...extra }).set(staff).expect(200)).body.items;
  const ids = (r: { id: string }[]) => r.map((x) => x.id);

  beforeAll(async () => {
    const { createApp } = await import("../dist/app.factory.js");
    app = await createApp();
    await app.init();
    http = app.getHttpServer();
    staff = await org();
    const acme = (await post(staff, "clients", { name: "Açúcar União" }).expect(201)).body.id;
    ana = await portalUser(acme, "Ana");
    bruno = await portalUser(acme, "Bruno");
    nota = (await post(ana, "portal/tickets", { subject: "Emissão de nota fiscal", description: "Rejeição 2 na SEFAZ" }).expect(201)).body.id; // nº 1
    sap = (await post(ana, "portal/tickets", { subject: "Acesso ao SAP" }).expect(201)).body.id; // nº 2
    outro = (await post(bruno, "portal/tickets", { subject: "Emissão do Bruno" }).expect(201)).body.id; // nº 3
    await post(staff, `tickets/${sap}/assume`).expect(200);
    await post(staff, `tickets/${sap}/messages`, { body: "SEGREDO devedor", visibility: "internal" }).expect(201);
    await post(staff, `tickets/${sap}/messages`, { body: "Liberamos a transação MIRO para você" }).expect(201);
  });
  afterAll(async () => { await app?.close(); });

  it("solicitante acha por número, pedaço de palavra sem acento, descrição e conversa", async () => {
    expect(ids(await mine(ana, "#1"))).toEqual([nota]);
    expect(ids(await mine(ana, "emissao"))).toEqual([nota]);
    expect(ids(await mine(ana, "FISC nota"))).toEqual([nota]);
    expect(ids(await mine(ana, "#2"))).toEqual([sap]);
    // "2" é o número de um e está na descrição do outro.
    expect(ids(await mine(ana, "2")).sort()).toEqual([nota, sap].sort());
    const [hit] = await mine(ana, "transacao miro");
    expect(hit).toMatchObject({ id: sap, match: expect.stringContaining("transação MIRO") });
    expect(await mine(ana, "emissao sap")).toEqual([]);
    expect(await mine(ana, "100%_")).toEqual([]);
  });

  it("solicitante nunca acha chamado de outra pessoa nem nota interna", async () => {
    expect(ids(await mine(ana, "bruno"))).toEqual([]);
    expect(ids(await mine(ana, "#3"))).toEqual([]);
    expect(await mine(ana, "segredo")).toEqual([]);
    expect(ids(await mine(bruno, "emissao"))).toEqual([outro]);
    expect(JSON.stringify(await mine(ana))).not.toContain("SEGREDO");
  });

  it("início mostra a última mensagem pública e se está sem ler", async () => {
    const row = async () => (await mine(ana)).find((r: { id: string }) => r.id === sap);
    expect(await row()).toMatchObject({ unread: true, lastMessage: { body: "Liberamos a transação MIRO para você", mine: false, author: "Admin" } });
    await request(http).get(`/v1/portal/tickets/${sap}`).set(ana).expect(200);
    expect(await row()).toMatchObject({ unread: false });
    await post(ana, `portal/tickets/${sap}/messages`, { body: "Funcionou" }).expect(201);
    expect(await row()).toMatchObject({ unread: false, lastMessage: { body: "Funcionou", mine: true, author: null } });
    expect((await mine(ana)).find((r: { id: string }) => r.id === nota)).toMatchObject({ unread: false, lastMessage: null });
    expect(Object.keys(await row())).not.toContain("description");
  });

  it("equipe acha por número (primeiro da lista), texto, empresa e pessoa; número comprido não quebra", async () => {
    expect(ids(await team("1"))[0]).toBe(nota);
    expect(ids(await team("2"))).toEqual([sap, nota]);
    expect(ids(await team("#2"))).toEqual([sap]);
    expect(ids(await team("emissao"))).toEqual([outro, nota]);
    expect(ids(await team("acucar bruno"))).toEqual([outro]);
    expect(await team("35240112345678000190550010000001231")).toEqual([]);
    expect(ids(await team("2", { status: "new" }))).toEqual([nota]);
  });

  it("outra organização não acha nada", async () => {
    const other = await org();
    expect((await request(http).get("/v1/tickets").query({ q: "emissao" }).set(other).expect(200)).body.items).toEqual([]);
  });
});
