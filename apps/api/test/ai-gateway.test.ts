import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AiGateway } from "../dist/ai/ai.gateway.js";
import { citedRefs, trimHistory } from "../dist/ai/assistant/assistant.service.js";
import { ASSISTANT_SYSTEM } from "../dist/ai/assistant/prompt.js";
import type { ChatRequest } from "../dist/ai/assistant/assistant.types.js";

// Servidor local que imita o streaming do provedor: exercita o laço de ferramentas sem rede nem chave.
type Block = Record<string, unknown> & { type: string };
interface Reply { stop: string; content: Block[]; hang?: boolean }
let server: Server;
let gateway: AiGateway;
let replies: Reply[] = [];
let bodies: { system: unknown; messages: { role: string; content: Block[] | string }[]; tool_choice: { type: string } }[] = [];

function stream(r: Reply): string {
  const ev = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  let out = ev("message_start", { message: { id: "msg_1", type: "message", role: "assistant", model: "claude-test", content: [], stop_reason: null, stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 90, cache_creation_input_tokens: 0 } } });
  r.content.forEach((b, index) => {
    const start = b.type === "text" ? { ...b, text: "" } : b.type === "tool_use" ? { ...b, input: {} } : b;
    out += ev("content_block_start", { index, content_block: start });
    if (b.type === "text") out += ev("content_block_delta", { index, delta: { type: "text_delta", text: b.text } });
    if (b.type === "tool_use") out += ev("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input) } });
    out += ev("content_block_stop", { index });
  });
  if (r.hang) return out;
  return out + ev("message_delta", { delta: { stop_reason: r.stop, stop_sequence: null }, usage: { output_tokens: 5 } }) + ev("message_stop", {});
}

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      bodies.push(JSON.parse(raw));
      const r = replies.length > 1 ? replies.shift()! : replies[0]!;
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(stream(r));
      if (!r.hang) res.end();
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.ANTHROPIC_API_KEY = "chave-de-teste";
  const prev = process.env.AI_PROVIDER;
  process.env.AI_PROVIDER = "anthropic";
  const { AiGateway } = await import("../dist/ai/ai.gateway.js");
  gateway = new AiGateway();
  process.env.AI_PROVIDER = prev;
});
afterAll(() => { server.closeAllConnections(); server.close(); delete process.env.ANTHROPIC_BASE_URL; delete process.env.ANTHROPIC_API_KEY; });
beforeEach(() => { bodies = []; });

const ask = (over: Partial<ChatRequest> = {}) => {
  const calls: unknown[] = [];
  let text = "";
  const req: ChatRequest = {
    system: "s", promptVersion: "v", context: "c", history: [{ role: "user", content: "oi" }], locale: "pt-BR", signal: new AbortController().signal,
    tools: [{ name: "look", description: "d", inputSchema: { type: "object", properties: {} } }],
    run: async (name, input) => { calls.push([name, input]); return { content: "{}", isError: false }; },
    onText: (d) => { text += d; }, ...over,
  };
  return gateway.chat(req).then((result) => ({ result, calls, text }));
};
const use = (id: string): Block => ({ type: "tool_use", id, name: "look", input: { n: 1 } });

describe("AiGateway.chat", () => {
  it("executa as ferramentas em paralelo, devolve tudo numa mensagem e soma o consumo", async () => {
    replies = [{ stop: "tool_use", content: [{ type: "thinking", thinking: "", signature: "sig" }, { type: "text", text: "Vou ver." }, use("a"), use("b")] }, { stop: "end_turn", content: [{ type: "text", text: "Pronto." }] }];
    const { result, calls, text } = await ask();
    expect(calls).toEqual([["look", { n: 1 }], ["look", { n: 1 }]]);
    expect(result).toMatchObject({ status: "succeeded", output: "Vou ver.\n\nPronto.", inputTokens: 200, outputTokens: 10 });
    expect(text).toBe(result.output);
    const [, assistant, results] = bodies[1]!.messages;
    // Raciocínio volta intacto; resultados casam com as chamadas.
    expect((assistant!.content as Block[]).map((b) => b.type)).toEqual(["thinking", "text", "tool_use", "tool_use"]);
    expect((results!.content as Block[]).map((b) => b.tool_use_id)).toEqual(["a", "b"]);
  });

  it("depois de troca de modelo, ignora chamada e raciocínio anteriores à troca", async () => {
    replies = [
      { stop: "tool_use", content: [{ type: "thinking", thinking: "", signature: "x" }, use("velha"), { type: "fallback", from: { model: "a" }, to: { model: "b" } }, use("nova")] },
      { stop: "end_turn", content: [{ type: "text", text: "ok" }] },
    ];
    const { calls } = await ask();
    expect(calls).toHaveLength(1);
    expect((bodies[1]!.messages[1]!.content as Block[]).map((b) => b.id ?? b.type)).toEqual(["fallback", "nova"]);
  });

  it("tem teto de rodadas: na última, o modelo só pode responder", async () => {
    replies = [{ stop: "tool_use", content: [use("a")] }];
    const { result } = await ask({ run: async () => { if (bodies.length === 9) replies = [{ stop: "end_turn", content: [{ type: "text", text: "fim" }] }]; return { content: "{}", isError: false }; } });
    expect(bodies).toHaveLength(10);
    expect(bodies.map((b) => b.tool_choice.type)).toEqual([...Array(9).fill("auto"), "none"]);
    expect(result.output).toBe("fim");
  });

  it("recusa e corte não viram resposta boa nem executam ferramenta", async () => {
    replies = [{ stop: "refusal", content: [use("a")] }];
    expect(await ask()).toMatchObject({ result: { status: "refused" }, calls: [] });
    replies = [{ stop: "max_tokens", content: [{ type: "text", text: "pela metade" }, use("a")] }];
    expect(await ask()).toMatchObject({ result: { status: "failed", error: "stop:max_tokens", output: "pela metade" }, calls: [] });
  });

  it("parar no meio interrompe a chamada e guarda o texto parcial", async () => {
    replies = [{ stop: "", content: [{ type: "text", text: "começo" }], hang: true }];
    const abort = new AbortController();
    const { result } = await ask({ signal: abort.signal, onText: () => setTimeout(() => abort.abort(), 20) });
    expect(result).toMatchObject({ status: "failed", error: "aborted", output: "começo" });
  });
});

describe("instruções do assistente", () => {
  it("a regra de escopo de suporte chega ao modelo em toda ida", async () => {
    replies = [{ stop: "tool_use", content: [use("a")] }, { stop: "end_turn", content: [{ type: "text", text: "ok" }] }];
    await ask({ system: ASSISTANT_SYSTEM });
    expect(bodies).toHaveLength(2);
    for (const b of bodies) expect(JSON.stringify(b.system)).toContain("você só atende assuntos do suporte");
  });
});

describe("histórico e fontes", () => {
  it("cita só o registro que aparece no texto, sem confundir #1 com #12", () => {
    const ref = (key: string) => ({ kind: "ticket" as const, id: key, key, label: key });
    expect(citedRefs("Veja #12 e a Prime One.", [ref("#1"), ref("#12"), ref("Prime One"), ref("Prime")]).map((r) => r.key)).toEqual(["#12", "Prime One", "Prime"]);
  });
  it("corta o histórico antigo e começa por uma pergunta", () => {
    const big = "x".repeat(25_000);
    const h = trimHistory([{ role: "user", content: big }, { role: "assistant", content: big }, { role: "user", content: big }, { role: "assistant", content: "a" }, { role: "user", content: "b" }]);
    expect(h.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
  });
});
