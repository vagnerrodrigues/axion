import { z } from "zod";
import type { ChatRequest, ToolSpec } from "./assistant/assistant.types.js";

/**
 * Modelo da própria plataforma (ADR-015): qualquer servidor com API no formato da OpenAI (/v1/chat/completions),
 * em qualquer host: llama.cpp, vLLM ou Ollama, no mesmo servidor, em outra máquina da rede ou na nuvem.
 * Sem SDK: são duas chamadas HTTP, e assim nenhum dado sai para um endereço que não esteja em AI_LOCAL_URL.
 */
export class LocalModelError extends Error {
  constructor(readonly code: string) { super(code); }
}

interface Usage { inputTokens: number; outputTokens: number }
interface ToolCall { id: string; type: "function"; function: { name: string; arguments: string } }
type Message =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };
interface Chunk {
  model?: string;
  error?: unknown;
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
  choices?: { finish_reason?: string | null; delta?: { content?: string | null; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] } }[];
}

const HEALTH_TTL_MS = 10_000;
const HEALTH_TIMEOUT_MS = 2_000;
const CHAT_MAX_TOKENS = 2_048;
/** Baixa de propósito: em modelo pequeno, mais variação vira ferramenta errada e dado inventado. */
const TEMPERATURE = 0.3;
/** Conta por baixo de quantos caracteres cabem num token (medido: 3,3 nas instruções, menos em JSON com ids). */
const CHARS_PER_TOKEN = 2.5;
/** "Confirme no cartão", nas três línguas: só é verdade se uma proposta foi criada. */
const CLAIMS_CARD = /(cart[ãa]o|tarjeta|\bcard\b)[^]*confirm|confirm[^]*(cart[ãa]o|tarjeta|\bcard\b)/i;
const NO_CARD = "[Aviso do sistema, não é a pessoa] Você falou em confirmar no cartão, mas nenhuma proposta foi criada, então não há cartão. Chame agora a ferramenta propose_* certa, com os dados desta conversa.";
const MAX_REPAIRS = 2;
const CUT = "… [texto cortado para caber]";

export class LocalModel {
  private readonly url: string;
  private readonly key: string | undefined;
  /** Tempo máximo sem receber nada. Não limita a resposta inteira, que em CPU pode ser longa. */
  private readonly idleMs: number;
  /** Tamanho do contexto de cada conversa no servidor do modelo (no llama.cpp, --ctx-size dividido por --parallel). */
  private readonly contextTokens: number;
  private health: { at: number; ok: Promise<boolean> } | null = null;

  constructor(readonly model: string, env: NodeJS.ProcessEnv = process.env) {
    this.url = localUrl(env);
    this.key = env.AI_LOCAL_API_KEY || undefined;
    this.idleMs = Number(env.AI_LOCAL_TIMEOUT_SEC || 180) * 1000;
    this.contextTokens = Number(env.AI_LOCAL_CONTEXT || 16_384);
  }

  /** O servidor do modelo responde? Guarda a resposta por alguns segundos: a tela pergunta a cada abertura. */
  available(): Promise<boolean> {
    if (!this.health || Date.now() - this.health.at > HEALTH_TTL_MS)
      this.health = {
        at: Date.now(),
        ok: fetch(`${this.url}/models`, { headers: this.headers(), signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) })
          .then(async (r) => { await r.body?.cancel(); return r.ok; }, () => false),
      };
    return this.health.ok;
  }

  /** Resposta em JSON no formato do schema. O servidor restringe a saída e o Zod confere de novo. */
  async json<S extends z.ZodType>(r: { system: string; user: string; schema: S; name: string; maxTokens: number }): Promise<Usage & { model: string; output: z.infer<S> | null; finish: string }> {
    const { $schema: _s, ...schema } = z.toJSONSchema(r.schema) as Record<string, unknown>;
    const res = await this.stream({
      messages: [{ role: "system", content: r.system }, { role: "user", content: r.user }],
      max_tokens: r.maxTokens, temperature: 0,
      response_format: { type: "json_schema", json_schema: { name: r.name, strict: true, schema } },
    });
    let output: z.infer<S> | null = null;
    if (res.finish === "stop") {
      try { output = r.schema.safeParse(JSON.parse(res.text)).data ?? null; } catch { /* não é JSON: fica null */ }
    }
    return { ...res, output };
  }

  /** Conversa com ferramentas. O consumo vai para `usage` a cada rodada, para não se perder se uma delas falhar. */
  async chat(r: ChatRequest, maxRounds: number, usage: Usage, emit: (delta: string) => void): Promise<{ model: string; finish: string }> {
    // O contexto (com a hora) vai na última mensagem, não nas instruções: assim instruções, ferramentas e histórico
    // formam um começo igual entre mensagens, que o servidor reaproveita em vez de reler. Em CPU isso decide a espera.
    const tools = r.tools.map(toolSpec);
    // Passar do contexto derruba a resposta inteira. O que sobra das instruções é dividido: até metade para o histórico
    // (sai o mais antigo) e o resto para o que as ferramentas trouxerem.
    let room = Math.max(4_000, (this.contextTokens - CHAT_MAX_TOKENS) * CHARS_PER_TOKEN - r.system.length - r.context.length - JSON.stringify(tools).length);
    const history: Message[] = fit(r.history, room / 2);
    room -= size(history);
    const last = history.at(-1);
    if (last?.role === "user") last.content = `${r.context}\n\nMensagem da pessoa:\n${last.content}`;
    const messages: Message[] = [{ role: "system", content: r.system }, ...history];
    let wrote = false, answer = "", repairs = 0;
    let carded = !!r.proposals?.some((p) => p.status === "pending") || !r.tools.some((t) => t.name.startsWith("propose_"));
    for (let round = 1; ; round++) {
      let fresh = true; // texto de uma nova rodada começa em outro parágrafo
      const res = await this.stream({
        messages, tools, tool_choice: repairs ? "required" : round < maxRounds ? "auto" : "none", max_tokens: CHAT_MAX_TOKENS, temperature: TEMPERATURE,
      }, r.signal, (delta) => {
        if (repairs) return; // a resposta já foi dada; falta só a proposta
        answer += delta;
        emit(fresh && wrote ? `\n\n${delta}` : delta);
        fresh = false; wrote = true;
      });
      usage.inputTokens += res.inputTokens; usage.outputTokens += res.outputTokens;
      // Há servidor que termina com "stop" mesmo chamando ferramenta: vale a chamada. Cortada no meio, não vale.
      const ended = ["tool_calls", "stop"].includes(res.finish);
      if (!res.calls.length || round >= maxRounds || !ended) {
        // Modelo pequeno às vezes descreve o chamado e manda confirmar sem criar a proposta: a pessoa ficaria esperando
        // um cartão que não existe. Cobra a ferramenta; se nem assim vier, a resposta sai marcada como incompleta.
        if (!ended || carded || !CLAIMS_CARD.test(answer)) return { model: res.model, finish: res.finish };
        if (repairs >= MAX_REPAIRS || round >= maxRounds) return { model: res.model, finish: "no_proposal" };
        repairs++;
        messages.push({ role: "assistant", content: res.text || answer }, { role: "user", content: NO_CARD });
        continue;
      }
      // Cada rodada usa no máximo metade do que resta, para sobrar espaço se o modelo consultar de novo.
      const each = Math.max(400, Math.floor(room / 2 / res.calls.length));
      const results = await Promise.all(res.calls.map(async (c): Promise<Message> => {
        const { content, isError } = await r.run(c.function.name, parseArgs(c.function.arguments));
        if (!isError && c.function.name.startsWith("propose_")) carded = true;
        return { role: "tool", tool_call_id: c.id, content: content.length > each ? content.slice(0, each) + CUT : content };
      }));
      room -= size(results) + res.text.length;
      if (repairs && carded) return { model: res.model, finish: "stop" };
      if (repairs && ++repairs > MAX_REPAIRS + 1) return { model: res.model, finish: "no_proposal" };
      messages.push({ role: "assistant", content: res.text || null, tool_calls: res.calls }, ...results);
    }
  }

  /** Faz o servidor ler o começo comum a toda conversa. true = pronto. */
  async warmUp(system: string, tools: ToolSpec[]): Promise<boolean> {
    try {
      await this.stream({ messages: [{ role: "system", content: system }, { role: "user", content: "." }], tools: tools.map(toolSpec), tool_choice: "auto", max_tokens: 1, temperature: 0 });
      return true;
    } catch { return false; }
  }

  private headers(): Record<string, string> {
    return { "content-type": "application/json", ...(this.key ? { authorization: `Bearer ${this.key}` } : {}) };
  }

  private async stream(body: Record<string, unknown>, signal?: AbortSignal, onText?: (delta: string) => void) {
    const idle = new AbortController();
    let timer = setTimeout(() => idle.abort(), this.idleMs);
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => idle.abort(), this.idleMs); };
    let text = "", finish = "", model = this.model;
    const usage: Usage = { inputTokens: 0, outputTokens: 0 };
    const calls: ToolCall[] = [];
    try {
      const res = await fetch(`${this.url}/chat/completions`, {
        method: "POST", headers: this.headers(), signal: signal ? AbortSignal.any([idle.signal, signal]) : idle.signal,
        body: JSON.stringify({
          model: this.model, stream: true, stream_options: { include_usage: true },
          // Responde direto, sem escrever o raciocínio antes: quem não conhece a opção ignora.
          chat_template_kwargs: { enable_thinking: false }, ...body,
        }),
      });
      if (!res.ok) { await res.body?.cancel(); throw new LocalModelError(`api_${res.status}`); }
      for await (const c of events(res.body!, alive)) {
        if (c.error) throw new LocalModelError("api_error");
        if (c.model) model = c.model;
        if (c.usage) { usage.inputTokens = c.usage.prompt_tokens ?? 0; usage.outputTokens = c.usage.completion_tokens ?? 0; }
        const choice = c.choices?.[0];
        if (choice?.delta?.content) { text += choice.delta.content; onText?.(choice.delta.content); }
        for (const d of choice?.delta?.tool_calls ?? []) {
          const i = d.index ?? 0;
          const call = (calls[i] ??= { id: d.id || `call_${i}`, type: "function", function: { name: "", arguments: "" } });
          if (d.id) call.id = d.id;
          call.function.name += d.function?.name ?? "";
          call.function.arguments += d.function?.arguments ?? "";
        }
        if (choice?.finish_reason) finish = choice.finish_reason;
      }
    } catch (e) {
      if (signal?.aborted) throw e;
      // Caiu: a próxima pergunta confere de novo em vez de confiar no último "está no ar".
      this.health = null;
      if (idle.signal.aborted) throw new LocalModelError("local_timeout");
      if (e instanceof LocalModelError) throw e;
      throw new LocalModelError(text || calls.length ? "local_interrupted" : "local_unreachable");
    } finally {
      clearTimeout(timer);
    }
    if (!finish) throw new LocalModelError("local_interrupted");
    return { ...usage, text, finish, model, calls: calls.filter(Boolean) };
  }
}

const toolSpec = (t: ToolSpec) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } });

const size = (list: { content: string | null }[]) => list.reduce((n, m) => n + (m.content?.length ?? 0), 0);

/** As mensagens mais novas que cabem, começando por uma da pessoa. A última sempre vai. */
function fit(history: ChatRequest["history"], max: number): ChatRequest["history"] {
  let from = history.length - 1;
  for (let n = history[from]?.content.length ?? 0; from > 0 && (n += history[from - 1]!.content.length) <= max; from--);
  while (from < history.length - 1 && history[from]!.role === "assistant") from++;
  return history.slice(Math.max(0, from)).map((m) => ({ ...m }));
}

/** Aceita com ou sem /v1 no fim: é o erro de configuração mais comum. */
export const localUrl = (env: NodeJS.ProcessEnv) => `${(env.AI_LOCAL_URL ?? "").trim().replace(/\/+$/, "").replace(/\/v1$/, "")}/v1`;

/** Argumento que não é JSON segue como texto: a ferramenta recusa e o modelo recebe o erro para corrigir. */
function parseArgs(raw: string): unknown {
  if (!raw.trim()) return {};
  try { return JSON.parse(raw); } catch { return raw; }
}

/** Eventos "data:" do fluxo. */
async function* events(body: ReadableStream<Uint8Array>, alive: () => void): AsyncGenerator<Chunk> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const part of body as unknown as AsyncIterable<Uint8Array>) {
    alive();
    buffer += decoder.decode(part, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop()!;
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return;
      if (data) yield JSON.parse(data) as Chunk;
    }
  }
}
