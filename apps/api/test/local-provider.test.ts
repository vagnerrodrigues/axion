import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AiGateway } from "../dist/ai/ai.gateway.js";
import type { ChatRequest } from "../dist/ai/assistant/assistant.types.js";
import { localUrl } from "../dist/ai/local.provider.js";

// Servidor que imita a API no formato da OpenAI (llama.cpp, vLLM, Ollama): sem rede e sem modelo.
interface Body { messages: { role: string; content: string | null; tool_call_id?: string; tool_calls?: { id: string }[] }[]; tools?: { function: { name: string } }[]; tool_choice?: string; response_format?: { json_schema: { schema: { properties: object } } }; model: string }
type Reply = { status?: number; deltas?: object[]; finish?: string | null; hang?: boolean; drop?: boolean };
let server: Server;
let port = 0;
let replies: Reply[] = [];
let bodies: Body[] = [];
let auth: (string | undefined)[] = [];
let healthy = true;
let AiGatewayClass: typeof AiGateway;

const KEYS = ["AI_PROVIDER", "AI_LOCAL_URL", "AI_LOCAL_MODEL", "AI_LOCAL_API_KEY", "AI_LOCAL_TIMEOUT_SEC", "AI_LOCAL_CONTEXT", "ANTHROPIC_API_KEY"] as const;
/** Gateway criado com um ambiente próprio: a configuração é lida no construtor. */
function make(env: Partial<Record<(typeof KEYS)[number], string>>): AiGateway {
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) { if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; }
  try { return new AiGatewayClass(); }
  finally { for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } }
}
const local = (over = {}) => make({ AI_LOCAL_URL: `http://127.0.0.1:${port}/v1/`, AI_LOCAL_MODEL: "modelo-teste", ...over });

beforeAll(async () => {
  AiGatewayClass = (await import("../dist/ai/ai.gateway.js")).AiGateway;
  server = createServer((req, res) => {
    auth.push(req.headers.authorization);
    if (req.url === "/v1/models") { res.writeHead(healthy ? 200 : 503).end("{}"); return; }
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      bodies.push(JSON.parse(raw));
      const r = replies.length > 1 ? replies.shift()! : replies[0]!;
      if (r.status) { res.writeHead(r.status).end("{}"); return; }
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (o: object) => res.write(`data: ${JSON.stringify({ model: "modelo-real", ...o })}\n\n`);
      for (const delta of r.deltas ?? []) send({ choices: [{ delta, finish_reason: null }] });
      if (r.hang) return;
      if (r.drop) { setTimeout(() => res.destroy(), 20); return; }
      if (r.finish !== null) send({ choices: [{ delta: {}, finish_reason: r.finish ?? "stop" }] });
      send({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 5 } });
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => { server.closeAllConnections(); server.close(); });
beforeEach(() => { bodies = []; auth = []; healthy = true; });

const ask = async (gateway: AiGateway, over: Partial<ChatRequest> = {}) => {
  const calls: unknown[] = [];
  let text = "";
  const result = await gateway.chat({
    system: "INSTRUÇÕES", promptVersion: "v", context: "CONTEXTO", history: [{ role: "user", content: "antes" }, { role: "assistant", content: "resposta" }, { role: "user", content: "oi" }],
    locale: "pt-BR", signal: new AbortController().signal, tools: [{ name: "look", description: "d", inputSchema: { type: "object", properties: {} } }],
    run: async (name, input) => { calls.push([name, input]); return { content: `{"n":${calls.length}}`, isError: false }; },
    onText: (d) => { text += d; }, ...over,
  });
  return { result, calls, text };
};
const say = (content: string) => ({ content });
/** A chamada chega em pedaços, como no streaming de verdade. */
const call = (index: number, id: string, args: string) => [
  { tool_calls: [{ index, id, type: "function", function: { name: "look", arguments: "" } }] },
  { tool_calls: [{ index, function: { arguments: args.slice(0, 3) } }] }, { tool_calls: [{ index, function: { arguments: args.slice(3) } }] },
];

describe("escolha do provedor", () => {
  it("o modelo próprio liga pelo endereço; o externo, só quando pedido por escrito", () => {
    expect(make({}).provider).toBe("off");
    expect(make({ ANTHROPIC_API_KEY: "esquecida" }).provider).toBe("off");
    expect(make({ ANTHROPIC_API_KEY: "k", AI_LOCAL_URL: "http://gpu:8080" }).provider).toBe("local");
    expect(make({ ANTHROPIC_API_KEY: "k", AI_PROVIDER: "anthropic" }).provider).toBe("anthropic");
    expect(make({ AI_PROVIDER: "local" }).enabled).toBe(false);
    expect(make({ AI_PROVIDER: "mock", AI_LOCAL_URL: "http://gpu:8080" }).provider).toBe("mock");
  });
  it("aceita o endereço com ou sem /v1", () => {
    for (const AI_LOCAL_URL of ["http://gpu:8080", "http://gpu:8080/", "http://gpu:8080/v1", " http://gpu:8080/v1/ "]) expect(localUrl({ AI_LOCAL_URL })).toBe("http://gpu:8080/v1");
  });
});

describe("conversa com o modelo próprio", () => {
  it("junta a chamada que chega em pedaços, executa e devolve o resultado casado pelo id", async () => {
    replies = [{ deltas: [say("Vou ver."), ...call(0, "a", '{"n":1}'), ...call(1, "b", '{"n":2}')], finish: "tool_calls" }, { deltas: [say("Pron"), say("to.")] }];
    const { result, calls, text } = await ask(local({ AI_LOCAL_API_KEY: "segredo" }));
    expect(calls).toEqual([["look", { n: 1 }], ["look", { n: 2 }]]);
    expect(result).toMatchObject({ provider: "local", model: "modelo-real", status: "succeeded", output: "Vou ver.\n\nPronto.", inputTokens: 200, outputTokens: 10 });
    expect(text).toBe(result.output);
    expect(bodies[1]!.messages.slice(-3).map((m) => m.tool_call_id ?? m.tool_calls?.map((c) => c.id))).toEqual([["a", "b"], "a", "b"]);
    expect(bodies[0]!.model).toBe("modelo-teste");
    expect(auth[0]).toBe("Bearer segredo");
  });

  it("o contexto que muda vai na última mensagem: instruções e histórico ficam iguais e são reaproveitados", async () => {
    replies = [{ deltas: [say("ok")] }];
    await ask(local());
    const m = bodies[0]!.messages;
    expect(m[0]).toEqual({ role: "system", content: "INSTRUÇÕES" });
    expect(m[1]!.content).toBe("antes");
    expect(m.at(-1)!.content).toMatch(/^CONTEXTO[\s\S]*oi$/);
  });

  it("aceita servidor que chama ferramenta e termina com stop; argumento quebrado volta para o modelo corrigir", async () => {
    replies = [{ deltas: call(0, "a", "{quebrado"), finish: "stop" }, { deltas: [say("ok")] }];
    const { result, calls } = await ask(local());
    expect(calls).toEqual([["look", "{quebrado"]]);
    expect(result.status).toBe("succeeded");
  });

  it("tem teto de rodadas e resposta cortada não executa ferramenta", async () => {
    replies = [{ deltas: call(0, "a", "{}"), finish: "tool_calls" }];
    const { result, calls } = await ask(local());
    expect(bodies).toHaveLength(10);
    expect(bodies.at(-1)!.tool_choice).toBe("none");
    expect(calls).toHaveLength(9);
    expect(result.status).toBe("failed");
    replies = [{ deltas: [say("metade"), ...call(0, "a", "{}")], finish: "length" }];
    expect(await ask(local())).toMatchObject({ result: { status: "failed", error: "stop:length", output: "metade" }, calls: [] });
  });

  it("corta o histórico antigo e o resultado enorme para caber no contexto do modelo", async () => {
    replies = [{ deltas: call(0, "a", "{}"), finish: "tool_calls" }, { deltas: [say("ok")] }];
    const long = Array.from({ length: 21 }, (_, i) => ({ role: i % 2 ? "assistant" as const : "user" as const, content: `${i}:${"x".repeat(1000)}` }));
    const { result } = await ask(local({ AI_LOCAL_CONTEXT: "6000" }), { history: long, run: async () => ({ content: "y".repeat(50_000), isError: false }) });
    expect(result.status).toBe("succeeded");
    const m = bodies[1]!.messages;
    expect(m[1]!.role).toBe("user");
    expect(m.filter((x) => x.role === "user").at(-1)!.content).toContain("20:x");
    expect(m.reduce((n, x) => n + (x.content?.length ?? 0), 0)).toBeLessThan((6000 - 2048) * 2.5);
    expect(m.at(-1)!.content).toContain("texto cortado");
  });

  describe("promessa de cartão sem proposta", () => {
    const propose = { tools: [{ name: "propose_ticket", description: "d", inputSchema: { type: "object", properties: {} } }] };
    const proposal = [{ tool_calls: [{ index: 0, id: "p", type: "function", function: { name: "propose_ticket", arguments: '{"subject":"x"}' } }] }];
    const claim = { deltas: [say("Falta só você confirmar no cartão.")] };
    it("cobra a ferramenta e o texto da pessoa não muda", async () => {
      replies = [claim, { deltas: [say("extra"), ...proposal], finish: "tool_calls" }];
      const { result, calls } = await ask(local(), propose);
      expect(calls).toEqual([["propose_ticket", { subject: "x" }]]);
      expect(bodies).toHaveLength(2);
      expect(bodies[1]!.tool_choice).toBe("required");
      expect(result).toMatchObject({ status: "succeeded", output: "Falta só você confirmar no cartão." });
    });
    it("sem proposta nem assim, a resposta sai como incompleta", async () => {
      replies = [claim];
      expect((await ask(local(), propose)).result).toMatchObject({ status: "failed", error: "stop:no_proposal" });
      expect(bodies.length).toBeLessThanOrEqual(3);
    });
    it("não cobra quando já há proposta esperando ou quando ela foi criada agora", async () => {
      replies = [claim];
      expect((await ask(local(), { ...propose, proposals: [{ action: "portal.create_ticket", status: "pending", summary: "x" }] })).result.status).toBe("succeeded");
      expect(bodies).toHaveLength(1);
      replies = [{ deltas: proposal, finish: "tool_calls" }, claim];
      expect((await ask(local(), propose)).result.status).toBe("succeeded");
      expect(bodies).toHaveLength(3);
    });
  });

  it("cada falha tem um código próprio", async () => {
    const error = async (r: Reply, env = {}) => { replies = [r]; return (await ask(local(env))).result.error; };
    expect(await error({ status: 401 })).toBe("api_401");
    expect(await error({ deltas: [say("a")], hang: true }, { AI_LOCAL_TIMEOUT_SEC: "0.1" })).toBe("local_timeout");
    expect(await error({ deltas: [say("a")], drop: true })).toBe("local_interrupted");
    expect(await error({ deltas: [say("a")], finish: null })).toBe("local_interrupted");
    expect((await ask(make({ AI_LOCAL_URL: "http://127.0.0.1:1" }))).result.error).toBe("local_unreachable");
  });

  it("parar no meio guarda o texto parcial", async () => {
    replies = [{ deltas: [say("começo")], hang: true }];
    const abort = new AbortController();
    const { result } = await ask(local(), { signal: abort.signal, onText: () => setTimeout(() => abort.abort(), 20) });
    expect(result).toMatchObject({ status: "failed", error: "aborted", output: "começo" });
  });
});

describe("triagem e disponibilidade", () => {
  const input = { subject: "s", description: null, customerMessages: [], intake: null, clientName: null, categories: ["Fiscal"] };
  const good = { summary: "r", priority: "high", type: "incident", category: "Fiscal", categoryConfidence: 7, language: "pt-BR", suggestedReply: "Olá", confidence: 0.8, rationale: "x" };
  it("pede JSON no formato da triagem e recusa o que não bate com ele", async () => {
    replies = [{ deltas: [say(JSON.stringify(good))] }];
    expect(await local().triage(input)).toMatchObject({ status: "succeeded", output: { category: "Fiscal", categoryConfidence: 1 } });
    expect(Object.keys(bodies[0]!.response_format!.json_schema.schema.properties)).toContain("categoryConfidence");
    replies = [{ deltas: [say(JSON.stringify({ ...good, priority: "altíssima" }))] }];
    expect(await local().triage(input)).toMatchObject({ status: "failed", output: null, error: "unparsed:stop" });
  });
  it("sabe quando o modelo está fora do ar", async () => {
    expect(await local().available()).toBe(true);
    healthy = false;
    expect(await local().available()).toBe(false);
    expect(await make({ AI_LOCAL_URL: "http://127.0.0.1:1" }).available()).toBe(false);
    expect(await make({}).available()).toBe(false);
    expect(await make({ AI_PROVIDER: "mock" }).available()).toBe(true);
  });
});

// O modelo já propôs "Chamado proposto: #1" e o chamado abriu como #7.
describe("número de chamado só depois de registrado", () => {
  const propose = [{ tool_calls: [{ index: 0, id: "p", type: "function", function: { name: "propose_ticket", arguments: "{}" } }] }];
  const reply = 'Vou abrir o chamado para analisarmos a denegação.\n\nChamado proposto: #1 — "Nota fiscal denegada em SP".\n\nFalta só você confirmar o chamado número 1 no cartão.';
  const clean = 'Vou abrir o chamado para analisarmos a denegação.\n\nChamado proposto: "Nota fiscal denegada em SP".\n\nFalta só você confirmar o chamado no cartão.';
  const found = async () => ({ content: '{"items":[{"number":1},{"number":3}]}', isError: false });
  const pieces = (s: string) => s.match(/[\s\S]{1,3}/g)!.map(say);

  it("tira o número inventado do texto transmitido e do gravado, mesmo chegando em pedaços", async () => {
    replies = [{ deltas: propose, finish: "tool_calls" }, { deltas: pieces(reply) }];
    const { result, text } = await ask(local());
    expect(result.output).toBe(clean);
    expect(text).toBe(clean);
  });

  it("número de outro chamado também não passa por número do novo", async () => {
    replies = [{ deltas: call(0, "a", "{}"), finish: "tool_calls" }, { deltas: propose, finish: "tool_calls" }, { deltas: pieces("O novo chamado #3 (#1) falta confirmar.") }];
    const { result, text } = await ask(local(), { run: found });
    expect(result.output).toBe("O novo chamado falta confirmar.");
    expect(text).toBe(result.output);
  });

  it("número escrito antes de chamar a ferramenta não chega à tela nem à voz", async () => {
    replies = [{ deltas: pieces("Chamado proposto: #1. Confirme no cartão.") }, { deltas: propose, finish: "tool_calls" }];
    const { result, text } = await ask(local(), { tools: [{ name: "propose_ticket", description: "d", inputSchema: { type: "object" } }] });
    expect(text).not.toContain("#1");
    expect(result.output).not.toContain("#1");
  });

  it("número que veio de registro continua: ferramenta, fala da pessoa e confirmação anterior", async () => {
    replies = [{ deltas: call(0, "a", "{}"), finish: "tool_calls" }, { deltas: pieces("Achei o #3 e o chamado #1. O #42 da sua mensagem e o #7 aberto seguem com a equipe.") }];
    const { result, text } = await ask(local(), { run: found, context: '{"propostas_desta_conversa":[{"status":"approved","summary":"#7"}]}', history: [{ role: "user", content: "e o chamado 42?" }] });
    expect(result.output).toBe("Achei o #3 e o chamado #1. O #42 da sua mensagem e o #7 aberto seguem com a equipe.");
    expect(text).toBe(result.output);
  });

  it("sem registro nenhum, número não aparece", async () => {
    replies = [{ deltas: pieces("Vou abrir o #9 agora. Há 3 chamados parecidos.") }];
    expect((await ask(local())).result.output).toBe("Vou abrir o novo chamado agora. Há 3 chamados parecidos.");
  });
});
