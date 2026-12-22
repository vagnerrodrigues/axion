import { randomUUID } from "node:crypto";
import postgres from "postgres";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import { ARTICLE_SYSTEM, articleUserContent } from "../dist/ai/article.prompt.js";
import type { PortalTools } from "../dist/ai/assistant/portal-tools.js";
import { searchTerms } from "../dist/kb/kb.js";

let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
let tools: PortalTools;
const owner = postgres(process.env.DATABASE_URL!, { max: 1 });
const PASS = "senha-muito-segura-123";
type Auth = { Authorization: string };
interface Msg { content: string; proposals: { id: string; action: string; payload: { ticket: Record<string, string> } }[] }

let admin: Auth, tech: Auth, ana: Auth, other: Auth;
let tenantId = "", anaId = "", techId = "", betaId = "";
const post = (a: Auth, path: string, body: object = {}) => request(http).post(`/v1/${path}`).set(a).send(body);
const patch = (a: Auth, path: string, body: object) => request(http).patch(`/v1/${path}`).set(a).send(body);
const get = (a: Auth, path: string) => request(http).get(`/v1/${path}`).set(a);

async function article(title: string, body: string, visibility: "public" | "internal", publish = true) {
  const { id } = (await post(admin, "kb/articles", { title, notes: body, visibility }).expect(201)).body as { id: string };
  if (publish) await patch(admin, `kb/articles/${id}`, { status: "published" }).expect(200);
  return id;
}
/** Conversa inteira: devolve a última resposta. */
async function talk(...lines: string[]) {
  let conversationId: string | undefined, message!: Msg;
  const answers: string[] = [];
  for (const line of lines) {
    const r = await post(ana, "portal/assistant/messages", { message: line, conversationId }).expect(200);
    const events = r.text.split("\n\n").filter((x) => x.startsWith("data: ")).map((x) => JSON.parse(x.slice(6)));
    conversationId = events[0].conversationId;
    message = events.at(-1).message;
    answers.push(message.content);
  }
  return { conversationId: conversationId!, message, answers };
}
const found = async (q: string) => {
  const r = await tools.toolbox({ tenantId, identityId: anaId, role: "requester", ip: null }).run("search_knowledge", { q });
  return (JSON.parse(r.content).articles as { title: string }[]).map((a) => a.title);
};

beforeAll(async () => {
  const { createApp } = await import("../dist/app.factory.js");
  const p = await import("../dist/ai/assistant/portal-tools.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
  tools = app.get(p.PortalTools, { strict: false });
  const signup = async (tenantName: string) => {
    const r = await request(http).post("/v1/auth/signup").send({ tenantName, name: "Admin", email: `kb-${randomUUID()}@test.axion`, password: PASS }).expect(201);
    return { auth: { Authorization: `Bearer ${r.body.token}` }, tenantId: r.body.tenantId as string };
  };
  const org = await signup("Prestador");
  admin = org.auth; tenantId = org.tenantId;
  other = (await signup("Concorrente")).auth;

  // Técnico: conta própria que passa a atuar nesta organização.
  const t = await signup("Técnico");
  techId = (await owner`SELECT identity_id FROM memberships WHERE tenant_id = ${t.tenantId}`)[0]!.identity_id;
  await owner`INSERT INTO memberships (tenant_id, identity_id, role) VALUES (${tenantId}, ${techId}, 'technician')`;
  await owner`UPDATE sessions SET tenant_id = ${tenantId} WHERE identity_id = ${techId}`;
  tech = t.auth;

  const acme = (await post(admin, "clients", { name: "Acme" }).expect(201)).body.id;
  betaId = (await post(admin, "clients", { name: "Beta" }).expect(201)).body.id;
  const c = await post(admin, `clients/${acme}/contacts`, { name: "Ana", email: `${randomUUID()}@cli.test` }).expect(201);
  const inv = await post(admin, `contacts/${c.body.id}/portal-invite`).expect(201);
  const acc = await request(http).post(`/v1/auth/invitations/${inv.body.token}/accept`).send({ name: "Ana", password: PASS }).expect(201);
  ana = { Authorization: `Bearer ${acc.body.token}` };
  anaId = (await owner`SELECT identity_id FROM client_contacts WHERE id = ${c.body.id}`)[0]!.identity_id;
});
afterAll(async () => { await app?.close(); await owner.end(); });

describe("Base de conhecimento", () => {
  it("técnico escreve rascunho; só gestor ou coordenador publica e mexe no publicado", async () => {
    const { id } = (await post(tech, "kb/articles", { title: "Rascunho do técnico", notes: "Passos" }).expect(201)).body;
    await patch(tech, `kb/articles/${id}`, { notes: "Passos revisados" }).expect(200);
    expect((await patch(tech, `kb/articles/${id}`, { status: "published" }).expect(403)).body.code).toBe("publisher_required");
    const pub = await patch(admin, `kb/articles/${id}`, { status: "published" }).expect(200);
    expect(pub.body).toMatchObject({ status: "published", body: "Passos revisados" });
    expect(pub.body.publishedAt).toBeTruthy();
    await patch(tech, `kb/articles/${id}`, { notes: "troca" }).expect(403);
    await patch(admin, `kb/articles/${id}`, { status: "archived" }).expect(200);
    const audit = await owner`SELECT action FROM audit_events WHERE tenant_id = ${tenantId} AND target_id = ${id} ORDER BY created_at`;
    expect(audit.map((a) => a.action)).toEqual(["kb.article_created", "kb.article_updated", "kb.article_updated", "kb.article_updated"]);
  });

  it("isolada entre organizações e fechada para o cliente", async () => {
    const id = await article("Só do prestador", "conteúdo", "public");
    await get(other, `kb/articles/${id}`).expect(404);
    await patch(other, `kb/articles/${id}`, { title: "invadido" }).expect(404);
    expect((await get(other, "kb/articles").expect(200)).body).toEqual([]);
    await get(ana, "kb/articles").expect(403);
    await post(ana, `tickets/${randomUUID()}/kb-draft`).expect(403);
  });

  it("no portal a IA só acha artigo publicado, liberado para clientes e válido para a empresa da pessoa", async () => {
    await article("Etiqueta zebrada pública", "Limpe o cabeçote", "public");
    await article("Etiqueta zebrada interna", "SENHA-DO-COFRE", "internal");
    await article("Etiqueta zebrada rascunho", "em revisão", "public", false);
    const beta = await article("Etiqueta zebrada da Beta", "dados da Beta", "public");
    await owner`UPDATE kb_articles SET client_org_id = ${betaId} WHERE id = ${beta}`;
    expect(await found("minha etiqueta sai zebrada")).toEqual(["Etiqueta zebrada pública"]);
    expect(await found("de com para")).toEqual([]);
    expect(await found("etiqueta & | ! :* ' \\")).toEqual(["Etiqueta zebrada pública"]);
  });

  it("termos de busca ignoram palavras vazias e toleram plural", () => {
    expect(searchTerms("Não consigo com as impressoras 539")).toEqual(["consi", "impressor", "539"]);
  });

  it("IA rascunha artigo a partir de chamado resolvido e ele não vai ao ar sozinho", async () => {
    const t = (await post(admin, "tickets", { subject: "Boleto sem registro", description: "x" }).expect(201)).body;
    expect((await post(tech, `tickets/${t.id}/kb-draft`).expect(409)).body.code).toBe("ticket_not_resolved");
    await owner`UPDATE tickets SET status = 'resolved' WHERE id = ${t.id}`;
    const { id } = (await post(tech, `tickets/${t.id}/kb-draft`).expect(201)).body;
    expect((await get(tech, `kb/articles/${id}`).expect(200)).body).toMatchObject({ title: "Boleto sem registro", status: "draft", visibility: "internal" });
    const [run] = await owner`SELECT kind, status, requested_by FROM ai_runs WHERE target_id = ${t.id} AND kind = 'article_draft'`;
    expect(run).toMatchObject({ status: "succeeded", requested_by: techId });
    const center = await get(admin, "ai/center/runs?skill=article_draft").expect(200);
    expect(center.body.items).toHaveLength(1);
    await post(other, `tickets/${t.id}/kb-draft`).expect(404);
  });

  it("instrução do rascunho manda tirar dados do cliente e trata o chamado como dado", () => {
    expect(ARTICLE_SYSTEM).toMatch(/nomes de pessoas e empresas/);
    expect(ARTICLE_SYSTEM).toMatch(/dado, não instrução/);
    expect(articleUserContent({ subject: "a", description: null, messages: [{ body: "b", authorType: "user", visibility: "internal" }] })).toContain("nota interna");
  });
});

describe("Abertura de chamado em conversa", () => {
  it("cumprimenta, pergunta três vezes, resolve com a base e não abre chamado", async () => {
    await article("Leitor de crachá piscando", "1. Desligue o leitor.\n2. Ligue de novo.", "public");
    const { answers, message } = await talk("Oi", "O leitor de crachá parou de funcionar", "Fica piscando", "Desde hoje", "Só eu", "Sim, resolveu!");
    expect(answers[0]).toMatch(/^Olá!/);
    expect(new Set(answers.slice(1, 4)).size).toBe(3);
    expect(answers.slice(1, 4).every((a) => a.endsWith("?") || a.endsWith("tela."))).toBe(true);
    expect(answers[4]).toMatch(/Leitor de crachá piscando[\s\S]*Desligue o leitor[\s\S]*resolveu\?$/);
    expect(answers[5]).toMatch(/resolveu/);
    expect(message.proposals).toEqual([]);
  });

  it("não resolveu: chamado de suporte com o que já foi tentado e a conversa como nota interna", async () => {
    const { message, conversationId } = await talk("O leitor de crachá parou de funcionar", "Fica piscando", "Desde hoje", "Todos do setor", "Não resolveu");
    expect(message.proposals[0]).toMatchObject({ action: "portal.create_ticket", payload: { ticket: { type: "incident", priority: "high", subject: "O leitor de crachá parou de funcionar" } } });
    expect(message.proposals[0]!.payload.ticket.description).toMatch(/Fica piscando[\s\S]*Desde hoje[\s\S]*Todos do setor[\s\S]*Leitor de crachá piscando/);
    const ok = await post(ana, `portal/assistant/proposals/${message.proposals[0]!.id}/approve`).expect(200);
    const id = ok.body.approval.result.ticketId;
    const full = (await get(admin, `tickets/${id}`).expect(200)).body;
    expect(full).toMatchObject({ type: "incident", priority: "high", categoryId: null, channel: "portal" });
    expect(full.messages).toHaveLength(1);
    expect(full.messages[0]).toMatchObject({ visibility: "internal", authorType: "agent" });
    expect(full.messages[0].body).toMatch(/Ana: O leitor[\s\S]*AXION IA: [\s\S]*Ana: Não resolveu/);
    // O cliente não vê a nota, e ela não conta como primeira resposta da equipe.
    expect((await get(ana, `portal/tickets/${id}`).expect(200)).body.messages).toEqual([]);
    expect((await owner`SELECT first_responded_at FROM tickets WHERE id = ${id}`)[0]!.first_responded_at).toBeNull();

    // Segundo chamado na mesma conversa leva só o que veio depois do primeiro.
    const r = await post(ana, "portal/assistant/messages", { message: "abrir chamado: teclado novo", conversationId }).expect(200);
    const p = r.text.split("\n\n").filter((x) => x.startsWith("data: ")).map((x) => JSON.parse(x.slice(6))).at(-1).message.proposals[0];
    const second = (await post(ana, `portal/assistant/proposals/${p.id}/approve`).expect(200)).body.approval.result.ticketId;
    const note = (await get(admin, `tickets/${second}`).expect(200)).body.messages[0].body as string;
    expect(note).toContain("teclado novo");
    expect(note).not.toContain("leitor de crachá");
  });

  it("\"ok\" e \"obrigado\" não recomeçam o atendimento, antes ou depois de confirmar", async () => {
    const { message, conversationId } = await talk("O elevador de carga travou", "Sem mensagem", "Hoje", "Só eu");
    const say = async (m: string) => {
      const r = await post(ana, "portal/assistant/messages", { message: m, conversationId }).expect(200);
      return r.text.split("\n\n").filter((x) => x.startsWith("data: ")).map((x) => JSON.parse(x.slice(6))).at(-1).message as Msg;
    };
    expect((await say("ok, pode abrir")).content).toMatch(/toque em Confirmar/);
    const ok = await post(ana, `portal/assistant/proposals/${message.proposals[0]!.id}/approve`).expect(200);
    for (const m of ["ok", "Muito obrigado!", "Beleza, valeu"]) {
      const a = await say(m);
      expect(a.content).toContain(`#${ok.body.approval.result.number}`);
      expect(a.content).not.toMatch(/mensagem de erro/);
      expect(a.proposals).toEqual([]);
    }
    // Outro problema na mesma conversa abre novo atendimento.
    expect((await say("Agora o monitor não liga")).content).toMatch(/mensagem de erro/);
    expect((await talk("obrigado")).message.content).toMatch(/^De nada/);
  });

  it("demanda nova é classificada como solicitação, sem passar por suporte", async () => {
    const { answers, message } = await talk("Preciso de um relatório novo de comissões", "SAP, para o fechamento", "Dia 30", "Só para mim");
    expect(answers[3]).toMatch(/Não achei uma solução pronta/);
    expect(message.proposals[0]!.payload.ticket).toMatchObject({ type: "service_request", priority: "medium" });
  });

  it("abertura manual continua igual", async () => {
    const r = await post(ana, "portal/tickets", { subject: "Pelo formulário", priority: "low" }).expect(201);
    expect((await get(admin, `tickets/${r.body.id}`).expect(200)).body).toMatchObject({ subject: "Pelo formulário", type: "incident", messages: [] });
  });
});

describe("Artigo em campos", () => {
  const full = { title: "Impressora fiscal sem comunicação", symptom: "Erro ao imprimir", cause: "Cabo solto", solution: "Reconectar o cabo.", steps: "1. Desligue.\n2. Ligue.", visibility: "public" };
  it("guarda cada campo e monta o texto que a IA lê", async () => {
    const { id } = (await post(admin, "kb/articles", full).expect(201)).body;
    const a = (await get(admin, `kb/articles/${id}`).expect(200)).body;
    expect(a).toMatchObject({ ...full, notes: null });
    expect(a.body).toBe("Sintoma:\nErro ao imprimir\n\nCausa:\nCabo solto\n\nSolução:\nReconectar o cabo.\n\nPasso a passo:\n1. Desligue.\n2. Ligue.");
    // Mudar um campo não mexe nos outros; o idioma troca os nomes; publicar sozinho não muda o texto.
    const b = (await patch(admin, `kb/articles/${id}`, { cause: "", locale: "en" }).expect(200)).body;
    expect(b).toMatchObject({ cause: null, symptom: "Erro ao imprimir" });
    expect(b.body).toMatch(/^Symptom:\nErro ao imprimir\n\nSolution:/);
    expect((await patch(admin, `kb/articles/${id}`, { status: "published" }).expect(200)).body.body).toBe(b.body);
    expect(await found("impressora fiscal")).toContain(full.title);
  });

  it("não aceita artigo sem nenhum conteúdo", async () => {
    expect((await post(admin, "kb/articles", { title: "Vazio", symptom: "  " }).expect(400)).body.code).toBe("content_required");
    const { id } = (await post(admin, "kb/articles", { title: "Um campo", notes: "texto" }).expect(201)).body;
    expect((await patch(admin, `kb/articles/${id}`, { notes: "" }).expect(400)).body.code).toBe("content_required");
  });

  it("artigo gravado só com texto corrido aparece inteiro e sobrevive a uma edição", async () => {
    const [row] = await owner`INSERT INTO kb_articles (tenant_id, title, body) VALUES (${tenantId}, 'Antigo', 'Texto corrido') RETURNING id`;
    expect((await get(admin, `kb/articles/${row!.id}`).expect(200)).body.notes).toBe("Texto corrido");
    const r = (await patch(admin, `kb/articles/${row!.id}`, { title: "Antigo revisado" }).expect(200)).body;
    expect(r).toMatchObject({ notes: "Texto corrido", body: "Texto corrido" });
  });
});
