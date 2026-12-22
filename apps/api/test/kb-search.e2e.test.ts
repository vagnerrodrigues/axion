import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import postgres from "postgres";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import { splitChunks } from "../dist/kb/embeddings.js";
import type { KbIndexer } from "../dist/kb/kb.indexer.js";
import type { PortalTools } from "../dist/ai/assistant/portal-tools.js";

/** Serviço de embeddings de teste: cada assunto é um eixo, então palavras diferentes do mesmo assunto ficam próximas. */
const TOPICS = [/impress|etiqueta|zebra|papel/i, /nota fiscal|nf-e|faturar|sefaz/i, /senha|login|acesso/i];
function vectorOf(text: string) {
  const v = Array<number>(1024).fill(0);
  TOPICS.forEach((re, i) => { if (re.test(text)) v[i] = 1; });
  if (!v.some(Boolean)) v[1000] = 1;
  return v;
}
let server: Server, app: INestApplication, http: ReturnType<INestApplication["getHttpServer"]>;
let indexer: KbIndexer, tools: PortalTools;
let down = false, onEmbed: (() => Promise<void>) | null = null;
const seen: string[] = [];
const owner = postgres(process.env.DATABASE_URL!, { max: 1 });
type Auth = { Authorization: string };
let admin: Auth, other: Auth, ana: Auth, tenantId = "", anaId = "", betaId = "";
const post = (a: Auth, path: string, body: object = {}) => request(http).post(`/v1/${path}`).set(a).send(body);
const patch = (a: Auth, path: string, body: object) => request(http).patch(`/v1/${path}`).set(a).send(body);
const get = (a: Auth, path: string) => request(http).get(`/v1/${path}`).set(a);

/** Outras suítes deixam artigos publicados na fila: processa até esvaziar. */
const drain = async () => { while (await indexer.runOnce()); };
async function article(title: string, body: string, visibility: "public" | "internal" = "public", a = admin) {
  const { id } = (await post(a, "kb/articles", { title, notes: body, visibility }).expect(201)).body as { id: string };
  await patch(a, `kb/articles/${id}`, { status: "published" }).expect(200);
  return id;
}
const search = async (q: string, audience = "team", a = admin) =>
  (await get(a, `kb/search?${new URLSearchParams({ q, audience })}`).expect(200)).body as { semantic: boolean; items: { id: string; title: string; similarity: number | null; passage: string }[] };
const titles = async (q: string, audience = "team", a = admin) => (await search(q, audience, a)).items.map((i) => i.title);
const portal = async (q: string) => {
  const r = await tools.toolbox({ tenantId, identityId: anaId, role: "requester", ip: null }).run("search_knowledge", { q });
  return JSON.parse(r.content).articles as { title: string; body: string; similarity: number | null; partial?: boolean }[];
};
const chunks = async (id: string) => (await owner`SELECT content FROM kb_chunks WHERE article_id = ${id} ORDER BY chunk_index`).map((r) => r.content as string);

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; }).on("end", async () => {
      const input = (JSON.parse(raw) as { input: string[] }).input;
      seen.push(...input);
      await onEmbed?.();
      if (down) { res.writeHead(503).end(); return; }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ data: input.map((t, index) => ({ index, embedding: vectorOf(t) })).reverse() }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.EMBEDDINGS_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { createApp } = await import("../dist/app.factory.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
  indexer = app.get((await import("../dist/kb/kb.indexer.js")).KbIndexer, { strict: false });
  tools = app.get((await import("../dist/ai/assistant/portal-tools.js")).PortalTools, { strict: false });
  const signup = async (tenantName: string) => {
    const r = await request(http).post("/v1/auth/signup").send({ tenantName, name: "Admin", email: `rag-${randomUUID()}@test.axion`, password: "senha-muito-segura-123" }).expect(201);
    return { auth: { Authorization: `Bearer ${r.body.token}` }, tenantId: r.body.tenantId as string };
  };
  const org = await signup("Prestador RAG");
  admin = org.auth; tenantId = org.tenantId;
  other = (await signup("Outro prestador")).auth;
  const acme = (await post(admin, "clients", { name: "Acme" }).expect(201)).body.id;
  betaId = (await post(admin, "clients", { name: "Beta" }).expect(201)).body.id;
  const c = await post(admin, `clients/${acme}/contacts`, { name: "Ana", email: `${randomUUID()}@cli.test` }).expect(201);
  const inv = await post(admin, `contacts/${c.body.id}/portal-invite`).expect(201);
  const acc = await request(http).post(`/v1/auth/invitations/${inv.body.token}/accept`).send({ name: "Ana", password: "senha-muito-segura-123" }).expect(201);
  ana = { Authorization: `Bearer ${acc.body.token}` };
  anaId = (await owner`SELECT identity_id FROM client_contacts WHERE id = ${c.body.id}`)[0]!.identity_id;
  await drain();
});
beforeEach(async () => { down = false; onEmbed = null; await owner`DELETE FROM kb_articles WHERE tenant_id = ${tenantId}`; });
afterAll(async () => { await app?.close(); server.close(); await owner.end(); });

describe("Busca semântica na base de conhecimento", () => {
  it("acha pelo sentido o que não tem nenhuma palavra em comum", async () => {
    const id = await article("Zebra com defeito", "Limpe o cabeçote.");
    expect(await titles("a impressora está falhando")).toEqual([]);
    const state = async () => (await get(admin, "kb/articles").expect(200)).body.find((a: { id: string }) => a.id === id).index;
    expect(await state()).toBe("queued");
    await drain();
    expect(await state()).toBe("indexed");
    const r = await search("a impressora está falhando");
    expect(r).toMatchObject({ semantic: true, items: [{ id, similarity: 1, passage: "Limpe o cabeçote." }] });
    expect(seen).toContain("Zebra com defeito\n\nLimpe o cabeçote.");
    expect(await titles("receita de bolo de cenoura")).toEqual([]);
  });

  it("junta as duas buscas: quem aparece nas duas vem primeiro, código exato continua valendo", async () => {
    await article("Faturar pedido", "Abra o pedido.");
    await article("Rejeição 539 da SEFAZ", "Duplicidade de nf-e.");
    await article("Coletor modelo 539", "Troque a bateria.");
    await drain();
    expect((await titles("nota fiscal com erro 539"))[0]).toBe("Rejeição 539 da SEFAZ");
    expect(await titles("nota fiscal com erro 539")).toContain("Coletor modelo 539");
  });

  it("no portal, a busca por sentido só alcança o que é público e vale para a empresa da pessoa", async () => {
    await article("Zebra pública", "Limpe o cabeçote.");
    await article("Zebra interna", "SENHA-DO-COFRE", "internal");
    const beta = await article("Zebra da Beta", "Dados da Beta.");
    await owner`UPDATE kb_articles SET client_org_id = ${betaId} WHERE id = ${beta}`;
    await article("Zebra de outra organização", "Segredo do concorrente.", "public", other);
    const draft = (await post(admin, "kb/articles", { title: "Zebra em rascunho", notes: "Em revisão.", visibility: "public" }).expect(201)).body.id;
    await drain();
    expect((await portal("a impressora está falhando")).map((a) => a.title)).toEqual(["Zebra pública"]);
    expect(await titles("a impressora está falhando", "client")).toEqual(["Zebra pública"]);
    expect((await titles("a impressora está falhando")).sort()).toEqual(["Zebra da Beta", "Zebra interna", "Zebra pública"]);
    expect(await titles("a impressora está falhando", "team", other)).toEqual(["Zebra de outra organização"]);
    expect(await chunks(draft)).toEqual([]);
    await get(ana, "kb/search?q=impressora").expect(403);
  });

  it("no atendimento do portal, o artigo achado só pelo sentido é oferecido antes de abrir chamado", async () => {
    await article("Zebra com defeito", "Limpe o cabeçote.");
    await drain();
    let conversationId: string | undefined, content = "";
    for (const message of ["A impressora parou de funcionar", "Não sai nada", "Desde hoje", "Só eu"]) {
      const r = await post(ana, "portal/assistant/messages", { message, conversationId }).expect(200);
      const events = r.text.split("\n\n").filter((x) => x.startsWith("data: ")).map((x) => JSON.parse(x.slice(6)));
      conversationId = events[0].conversationId;
      content = events.at(-1).message.content;
    }
    expect(content).toMatch(/Zebra com defeito[\s\S]*Limpe o cabeçote/);
  });

  it("artigo que vira interno ou sai do ar some na hora; texto antigo não responde", async () => {
    const id = await article("Zebra", "Texto antigo.");
    await drain();
    await patch(admin, `kb/articles/${id}`, { visibility: "internal" }).expect(200);
    expect(await portal("impressora falhando")).toEqual([]);
    expect(await chunks(id)).toEqual(["Texto antigo."]); // só mudou quem lê: não reindexa
    await patch(admin, `kb/articles/${id}`, { notes: "Texto novo." }).expect(200);
    expect(await chunks(id)).toEqual([]);
    await drain();
    expect(await chunks(id)).toEqual(["Texto novo."]);
    await patch(admin, `kb/articles/${id}`, { status: "archived" }).expect(200);
    expect(await chunks(id)).toEqual([]);
    expect(await titles("impressora falhando")).toEqual([]);
  });

  it("edição no meio da indexação: a versão antiga não é gravada", async () => {
    const id = await article("Zebra", "Versão um.");
    onEmbed = async () => { onEmbed = null; await patch(admin, `kb/articles/${id}`, { notes: "Versão dois." }).expect(200); };
    await indexer.runOnce();
    expect(await chunks(id)).toEqual([]);
    await drain();
    expect(await chunks(id)).toEqual(["Versão dois."]);
  });

  it("modelo fora do ar: busca por palavras continua e o artigo volta para a fila", async () => {
    const id = await article("Zebra com defeito", "Limpe o cabeçote.");
    down = true;
    await indexer.runOnce();
    const row = async () => (await owner`SELECT status, error, run_after > now() AS later FROM kb_index WHERE article_id = ${id}`)[0];
    expect(await row()).toMatchObject({ status: "queued", error: "embeddings_http_503", later: true });
    expect((await get(admin, "kb/articles").expect(200)).body[0].index).toBe("retrying");
    expect(await titles("zebra")).toEqual(["Zebra com defeito"]);
    down = false;
    await owner`UPDATE kb_index SET run_after = now() WHERE article_id = ${id}`;
    await drain();
    expect(await row()).toMatchObject({ status: "indexed", error: null });
  });

  it("artigo longo: a IA recebe os trechos da pergunta, não o começo do texto", async () => {
    const filler = Array.from({ length: 12 }, (_, i) => `Parágrafo ${i} sobre assuntos gerais. ${"texto comum ".repeat(60)}`);
    filler.splice(9, 0, `Para redefinir a senha, use o menu Conta. ${"detalhe ".repeat(90)}`);
    const id = await article("Manual do sistema", filler.join("\n\n"));
    await drain();
    const [a] = await portal("esqueci meu login");
    expect(a).toMatchObject({ title: "Manual do sistema", partial: true });
    expect(a!.body).toContain("redefinir a senha");
    expect(a!.body.length).toBeLessThanOrEqual(5000);
    expect((await chunks(id)).length).toBeGreaterThan(5);
  });

  it("troca de modelo reindexa tudo", async () => {
    const id = await article("Zebra", "Limpe.");
    await drain();
    await owner`UPDATE kb_index SET model = 'antigo' WHERE article_id = ${id}`;
    await owner`UPDATE kb_chunks SET embedding_model = 'antigo' WHERE article_id = ${id}`;
    expect(await titles("impressora falhando")).toEqual([]);
    await indexer.requeue();
    await drain();
    expect(await titles("impressora falhando")).toEqual(["Zebra"]);
  });

  it("divide em trechos sem perder texto e com um pouco de repetição", () => {
    expect(splitChunks("  curto  ")).toEqual(["curto"]);
    expect(splitChunks("x".repeat(3000)).join("").length).toBe(3000);
    const words = Array.from({ length: 900 }, (_, i) => `p${i}`);
    const parts = splitChunks(words.join(" "));
    expect(parts.every((p) => p.length <= 1200)).toBe(true);
    const got = parts.flatMap((p) => p.split(" "));
    expect(words.every((w) => got.includes(w))).toBe(true);
    expect(got.length).toBeGreaterThan(words.length);
  });
});
