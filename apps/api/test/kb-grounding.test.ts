import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { pickRelevant } from "../dist/kb/relevance.js";
import { asksPriority, ground, groundingQueries, groundTicket, isSocial, isTicketMessage, missingSource, ticketNumber } from "../dist/ai/assistant/grounding.js";

/**
 * Artigos reais da base (SAP B1) e a semelhança de cada pergunta com cada um, medida com o BGE-M3 (o mesmo modelo
 * do servidor). Trocou o modelo de vetores ou as regras de relevância: medir de novo.
 */
const load = <T>(f: string) => JSON.parse(readFileSync(new URL(`./fixtures/kb-sap/${f}`, import.meta.url), "utf8")) as T;
const articles = load<{ title: string; body: string }[]>("articles.json");
const questions = load<{ q: string; want: string | null; sim: number[] }[]>("questions.json");
const hits = (sim: number[]) => articles.map((a, i) => ({ ...a, similarity: sim[i]! >= 0.4 ? sim[i]! : null }));
const user = (content: string) => ({ role: "user" as const, content });
const bot = (content: string) => ({ role: "assistant" as const, content });
const XML = "Quero saber como que eu importo um xml da nota fiscal de entrada.";

describe("Base de conhecimento real: cada pergunta acha o seu artigo e só ele", () => {
  it.each(questions.filter((x) => x.want))("$q", ({ q, want, sim }) => {
    const found = pickRelevant(q, hits(sim)).map((a) => a.title);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(want!);
  });
  it.each(questions.filter((x) => !x.want))("sem artigo: $q", ({ q, sim }) => {
    expect(pickRelevant(q, hits(sim))).toEqual([]);
  });
});

describe("Consulta à base antes do modelo", () => {
  const search = async (q: string) => pickRelevant(q, hits(questions.find((x) => x.q === q.trim())?.sim ?? articles.map(() => 0)));

  it("anexa só o artigo de XML, nunca o de filial", async () => {
    const g = await ground([user(XML)], "portal", search);
    expect(g.articles.map((a) => a.title)).toEqual(["SAP B1: como importar o XML da nota fiscal de entrada"]);
    expect(g.block).toContain("importar o XML");
    expect(g.block).not.toContain("nova filial");
  });

  it("\"você olhou na base?\" volta à pergunta anterior", async () => {
    const history = [user(XML), bot("Não sei."), user("Ok, mas você olhou na base de conhecimento?")];
    expect(groundingQueries(history)).toEqual([XML]);
    expect((await ground(history, "portal", search)).articles).toHaveLength(1);
  });

  it("pergunta nova não herda o assunto anterior; sem artigo, manda dizer que não há", async () => {
    const history = [user(XML), bot("Passos..."), user("como configuro a assinatura de e-mail no Outlook?")];
    const g = await ground(history, "portal", search);
    expect(g.articles).toEqual([]);
    expect(g.block).toMatch(/nenhum artigo/);
  });

  it("cumprimento e \"ok\" não consultam a base", () => {
    for (const m of ["Oi", "ok, obrigado!", "Sim, resolveu!"]) expect(groundingQueries([user(XML), bot("x"), user(m)])).toEqual([]);
  });

  const before = [user(XML), bot("Passos...")];

  it.each([
    "Boa noite, obrigado", "Não tenho mais dúvidas. Obrigado pela sua informação. Boa noite.", "Obrigado pela ajuda, Lívia!",
    "Perfeito, era só isso. Até mais!", "Oi, tudo bem?", "Entendi, vou testar aqui amanhã. Valeu!", "Deu certo, muito obrigada pelo atendimento",
    "Show, ficou claro. Bom fim de semana!", "Obrigado pelo retorno, boa noite", "thanks, bye", "Muchas gracias, hasta luego",
  ])("conversa sem assunto não consulta nada: %s", async (m) => {
    let calls = 0;
    const g = await ground([...before, user(m)], "portal", async () => { calls++; return []; });
    expect(isSocial(m)).toBe(true);
    expect(calls).toBe(0);
    expect(g).toEqual({ block: "", articles: [] });
  });

  it.each([
    "Boa noite! Como importo o XML da nota de entrada?", "Obrigado, mas como cadastro uma filial?", "não funcionou", "Ainda não deu certo",
    "O sistema não resolveu meu pedido de venda", "Bom dia, preciso cancelar uma nota fiscal", "Ok, mas você olhou na base de conhecimento?",
  ])("dúvida real consulta: %s", (m) => {
    expect(isSocial(m)).toBe(false);
    expect(groundingQueries([...before, user(m)]).length).toBeGreaterThan(0);
  });

  it("frase solta não traz de volta o artigo da pergunta anterior", () => {
    const m = "Semana que vem o pessoal do financeiro começa a usar";
    expect(groundingQueries([...before, user(m)])).toEqual([m]);
  });

  it("resposta com passos sem dizer o artigo ganha a fonte; quem já citou não repete", () => {
    const a = [{ title: "SAP B1: como importar o XML da nota fiscal de entrada", body: "" }];
    const steps = "1. Abra o add-on.\n2. Clique em Importar.";
    expect(missingSource(steps, a, "pt-BR")).toContain(a[0]!.title);
    expect(missingSource(`Pelo artigo "como importar o XML da nota fiscal de entrada":\n${steps}`, a, "pt-BR")).toBe("");
    expect(missingSource("Qual erro aparece?", a, "pt-BR")).toBe("");
  });
});

describe("Chamado da própria pessoa anexado pelo servidor", () => {
  const facts = { number: 9, subject: "Cotação", status: "open", priority: "low", assignee: "Bruno", updatedAt: new Date("2026-12-26T04:02:00Z"), lastReply: { by: "Bruno", at: new Date("2026-12-26T04:02:00Z"), body: "Já estou olhando" } };
  const proposed: number[] = [];
  const access = { ticket: async (n: number) => (n === 9 ? facts : null), openNumbers: async () => [9], propose: async (n: number) => { proposed.push(n); return true; } };
  const opened = [user("Feito, chamado criado."), bot("O chamado #9 está com a equipe.")];
  const run = (m: string, before = opened) => groundTicket([...before, user(m)], access, "America/Sao_Paulo");

  it.each([
    "Qual o status do chamado número 9?", "Veja quem é o responsável por ele.", "Ok, teve alguma atualização?",
    "Já teve atualização, alguém da equipe atendeu. Verifique novamente.",
  ])("%s", async (m) => {
    expect(isTicketMessage(m)).toBe(true);
    expect(groundingQueries([...opened, user(m)])).toEqual([]);
    const block = await run(m);
    expect(block).toContain('"responsavel_pelo_atendimento":"Bruno"');
    expect(block).toContain("Já estou olhando");
  });

  it("pedido de prioridade vira proposta; perguntar a prioridade não", async () => {
    proposed.length = 0;
    await run("Qual a prioridade dele?");
    expect(proposed).toEqual([]);
    expect(await run("Ok, coloque uma nota interna pedindo prioridade.")).toContain("Confirmar");
    expect(proposed).toEqual([9]);
    expect(asksPriority("qual a prioridade?")).toBe(false);
  });

  it("sem número na conversa usa o único em aberto só se falar de chamado; abrir chamado não consulta", async () => {
    expect(ticketNumber([user("o sistema parou")])).toBeNull();
    expect(await run("meu chamado teve retorno?", [])).toContain("#9");
    expect(await run("isso é prioridade", [])).toBe("");
    expect(await run("Pode abrir o charmado.")).toBe("");
    expect(groundingQueries([user("como gerar uma cotação de vendas?"), bot("..."), user("Pode abrir o charmado.")])).toEqual([]);
  });

  it("correção longa volta à pergunta com assunto", () => {
    const first = "Quero saber como eu faço para gerar uma cotação de vendas e gerar o vídeo de venda.";
    expect(groundingQueries([user(first), bot("?"), user("NOSP Business One."), bot("?"), user("E você está me falando do que sabe ou com base na base de conhecimento?")])).toContain(first);
  });
});
