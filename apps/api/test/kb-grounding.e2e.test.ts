import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";

/** Modelo falso que guarda o que recebeu e responde sem chamar ferramenta nenhuma, como o modelo pequeno fez. */
const received: { messages: { role: string; content: string }[] }[] = [];
let server: Server, app: INestApplication, http: ReturnType<INestApplication["getHttpServer"]>;
type Auth = { Authorization: string };
let admin: Auth, ana: Auth;
const before = { ...process.env };
const post = (a: Auth, path: string, body: object = {}) => request(http).post(`/v1/${path}`).set(a).send(body);
const PASS = "senha-muito-segura-123";
const articles = JSON.parse(readFileSync(new URL("./fixtures/kb-sap/articles.json", import.meta.url), "utf8")) as { title: string; body: string }[];
const ANSWER = "1. Abra o add-on fiscal.\n2. Clique em Importar.";

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; }).on("end", () => {
      if (req.url?.endsWith("/models")) { res.end("{}"); return; }
      const body = JSON.parse(raw) as (typeof received)[number] & { max_tokens: number };
      if (body.max_tokens > 1) received.push(body);
      res.setHeader("content-type", "text/event-stream");
      res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: ANSWER }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  Object.assign(process.env, { AI_PROVIDER: "local", AI_LOCAL_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, EMBEDDINGS_URL: "off", AI_WORKER: "off" });
  const { createApp } = await import("../dist/app.factory.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
  const org = await request(http).post("/v1/auth/signup").send({ tenantName: "Base", name: "Admin", email: `kg-${randomUUID()}@test.axion`, password: PASS }).expect(201);
  admin = { Authorization: `Bearer ${org.body.token}` };
  const acme = (await post(admin, "clients", { name: "Acme" }).expect(201)).body.id;
  const c = await post(admin, `clients/${acme}/contacts`, { name: "Camila", email: `${randomUUID()}@cli.test` }).expect(201);
  const inv = await post(admin, `contacts/${c.body.id}/portal-invite`).expect(201);
  const acc = await request(http).post(`/v1/auth/invitations/${inv.body.token}/accept`).send({ name: "Camila", password: PASS }).expect(201);
  ana = { Authorization: `Bearer ${acc.body.token}` };
  for (const a of articles) {
    const { id } = (await post(admin, "kb/articles", { title: a.title, notes: a.body, visibility: "public" }).expect(201)).body as { id: string };
    await request(http).patch(`/v1/kb/articles/${id}`).set(admin).send({ status: "published" }).expect(200);
  }
}, 60_000);
afterAll(async () => { await app?.close(); server?.close(); process.env = before; });

async function say(a: Auth, path: string, message: string, conversationId?: string) {
  const r = await post(a, `${path}/messages`, { message, conversationId }).expect(200);
  const events = r.text.split("\n\n").filter((x) => x.startsWith("data: ")).map((x) => JSON.parse(x.slice(6)));
  const sent = received.at(-1)!.messages.findLast((m) => m.role === "user")!.content;
  return { conversationId: events[0].conversationId as string, message: events.at(-1).message as { content: string; meta: { tools: string[] } }, sent };
}

describe("O servidor consulta a base antes de o modelo responder", () => {
  it.each(["portal/assistant", "ai/assistant"])("%s: o artigo de XML vai junto com a pergunta e a resposta diz a fonte", async (path) => {
    const who = path.startsWith("portal") ? ana : admin;
    const first = await say(who, path, "Quero saber como que eu importo um xml da nota fiscal de entrada.");
    expect(first.sent).toContain("### Artigo: SAP B1: como importar o XML da nota fiscal de entrada");
    expect(first.sent).not.toContain("nova filial");
    expect(first.message.meta.tools).toContain("search_knowledge");
    expect(first.message.content).toContain(`${ANSWER}\n\nFonte: artigo "SAP B1: como importar o XML da nota fiscal de entrada"`);
    const again = await say(who, path, "Ok, mas você olhou na base de conhecimento?", first.conversationId);
    expect(again.sent).toContain("como importar o XML");
  });

  it("assunto sem artigo: o modelo é avisado de que a base não tem", async () => {
    const r = await say(ana, "portal/assistant", "como configuro a assinatura de e-mail no Outlook?");
    expect(r.sent).toMatch(/nenhum artigo trata/);
    expect(r.sent).not.toContain("### Artigo");
  });

  it("chamado: responsável e resposta pública vão junto (nota interna nunca) e prioridade vira cartão", async () => {
    const ticket = (await post(ana, "portal/tickets", { subject: "Cotação de vendas" }).expect(201)).body as { id: string; number: number };
    await post(admin, `tickets/${ticket.id}/assume`).expect(200);
    await post(admin, `tickets/${ticket.id}/messages`, { body: "NOTA-SECRETA", visibility: "internal" }).expect(201);
    await post(admin, `tickets/${ticket.id}/messages`, { body: "Já estou olhando" }).expect(201);
    const asked = await say(ana, "portal/assistant", `Quem é o responsável pelo chamado ${ticket.number}?`);
    expect(asked.sent).toContain('"responsavel_pelo_atendimento":"Admin"');
    expect(asked.sent).toContain("Já estou olhando");
    expect(asked.sent).not.toContain("NOTA-SECRETA");
    const r = await post(ana, "portal/assistant/messages", { message: "coloque uma nota interna pedindo prioridade", conversationId: asked.conversationId }).expect(200);
    const done = JSON.parse(r.text.split("\n\n").filter((x) => x.startsWith("data: ")).at(-1)!.slice(6)).message;
    expect(done.proposals).toMatchObject([{ action: "portal.reply", status: "pending", payload: { number: ticket.number } }]);
  });
});
