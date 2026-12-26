import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { Injectable, Logger } from "@nestjs/common";
import type { ChatRequest, ToolSpec } from "./assistant/assistant.types.js";
import { mockChat } from "./assistant/mock.js";
import { ticketNumberGuard } from "./assistant/ticket-numbers.js";
import { ARTICLE_PROMPT_VERSION, ARTICLE_SYSTEM, articleDraftSchema, articleUserContent, mockArticle, type ArticleDraft, type ArticleSource } from "./article.prompt.js";
import { LocalModel, LocalModelError } from "./local.provider.js";
import { FLOW_PROMPT_VERSION, FLOW_SYSTEM, flowProposalSchema, flowUserContent, mockFlowProposal, type FlowProposal, type FlowProposalInput } from "./flow-proposal.js";
import { mockTeach, TEACH_PROMPT_VERSION, teachSchema, type Teach } from "./teach.prompt.js";
import { mockTriage, TRIAGE_PROMPT_VERSION, TRIAGE_SYSTEM, triageSchema, triageUserContent, type Triage, type TriageInput } from "./triage.js";

export type AiProvider = "local" | "anthropic" | "mock" | "off";

export interface GatewayResult<T> {
  provider: AiProvider;
  model: string;
  promptVersion: string;
  status: "succeeded" | "failed" | "refused";
  output: T | null;
  error: string | null;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
}

/** Idas ao modelo por mensagem. Na última, ele responde com o que já consultou. */
const MAX_ROUNDS = 10;
type BetaBlock = Anthropic.Beta.BetaContentBlock;

/**
 * Recusa no meio da resposta: o provedor troca de modelo e marca o ponto com um bloco `fallback`.
 * Pensamento e chamadas de ferramenta de antes da troca não valem mais e não podem ser reenviados.
 */
export function usableBlocks(content: BetaBlock[]): BetaBlock[] {
  const last = content.findLastIndex((b) => b.type === "fallback");
  return content.filter((b, i) => i >= last || !["thinking", "redacted_thinking", "tool_use"].includes(b.type));
}

const errorCode = (e: unknown) => e instanceof LocalModelError ? e.code
  : e instanceof Anthropic.APIError ? `api_${e.status ?? "error"}` : e instanceof Error ? e.name : "error";
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

/**
 * Único ponto de saída para modelos de IA. Quem chama não conhece SDK nem chave:
 * recebe resultado tipado + métricas para gravar em ai_runs.
 */
@Injectable()
export class AiGateway {
  private readonly log = new Logger("AiGateway");
  readonly provider: AiProvider;
  readonly model: string;
  private readonly effort: "low" | "medium" | "high";
  private client: Anthropic | null = null;
  private readonly local: LocalModel | null;

  constructor() {
    // Provedor externo só com AI_PROVIDER=anthropic escrito: uma chave esquecida no ambiente não manda dado para fora.
    const env = (process.env.AI_PROVIDER || undefined) as AiProvider | undefined;
    const wanted = env ?? (process.env.AI_LOCAL_URL ? "local" : "off");
    if (wanted === "local" && !process.env.AI_LOCAL_URL) this.log.error("AI_PROVIDER=local sem AI_LOCAL_URL: a IA fica desligada");
    this.provider = wanted === "local" && !process.env.AI_LOCAL_URL ? "off" : wanted;
    this.model = this.provider === "mock" ? "mock-triage"
      : this.provider === "local" ? (process.env.AI_LOCAL_MODEL || "axion-local") : (process.env.AI_MODEL || "claude-opus-5-5");
    this.local = this.provider === "local" ? new LocalModel(this.model) : null;
    this.effort = ((process.env.AI_EFFORT || undefined) as "low" | "medium" | "high" | undefined) ?? "low";
  }

  get enabled() { return this.provider !== "off"; }
  /** Um modelo próprio atende poucas execuções por vez: a fila automática não pode deixar quem conversa esperando. */
  get batch() { return this.local ? 1 : 4; }

  /** Ligada e respondendo agora. Só o modelo próprio é conferido; os outros valem pela configuração. */
  async available() { return this.enabled && (!this.local || (await this.local.available())); }

  get needsWarmUp() { return !!this.local; }
  async warmUp(system: string, tools: ToolSpec[]) { return this.local ? this.local.warmUp(system, tools) : true; }

  private anthropic() {
    // A SDK lê ANTHROPIC_API_KEY do ambiente; nunca passa pelo código.
    this.client ??= new Anthropic({ timeout: 60_000, maxRetries: 2 });
    return this.client;
  }

  async triage(input: TriageInput, extra = ""): Promise<GatewayResult<Triage>> {
    const base = { provider: this.provider, model: this.model, promptVersion: TRIAGE_PROMPT_VERSION };
    const started = Date.now();
    if (this.provider === "mock") {
      return { ...base, status: "succeeded", output: mockTriage(input), error: null, inputTokens: 0, outputTokens: 0, latencyMs: Date.now() - started };
    }
    const clean = (out: Triage): Triage => ({ ...out, confidence: clamp01(out.confidence), categoryConfidence: out.category ? clamp01(out.categoryConfidence) : 0 });
    try {
      if (this.local) {
        const { output, finish, ...res } = await this.local.json({ system: TRIAGE_SYSTEM + extra, user: triageUserContent(input), schema: triageSchema, name: "triage", maxTokens: 1500 });
        const usage = { model: res.model, inputTokens: res.inputTokens, outputTokens: res.outputTokens, latencyMs: Date.now() - started };
        return output ? { ...base, ...usage, status: "succeeded", output: clean(output), error: null }
          : { ...base, ...usage, status: "failed", output: null, error: `unparsed:${finish}` };
      }
      const res = await this.anthropic().beta.messages.parse({
        model: this.model,
        max_tokens: 4000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system: [{ type: "text", text: TRIAGE_SYSTEM + extra, cache_control: { type: "ephemeral" } }],
        messages: [{ role: "user", content: triageUserContent(input) }],
        output_config: { effort: this.effort, format: betaZodOutputFormat(triageSchema) },
      });
      const usage = { inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens, latencyMs: Date.now() - started };
      if (res.stop_reason === "refusal") {
        return { ...base, ...usage, status: "refused", output: null, error: res.stop_details?.category ?? "refusal" };
      }
      if (!res.parsed_output) return { ...base, ...usage, status: "failed", output: null, error: `unparsed:${res.stop_reason}` };
      return { ...base, ...usage, model: res.model, status: "succeeded", output: clean(res.parsed_output), error: null };
    } catch (e) {
      const msg = errorCode(e);
      this.log.warn(`triage falhou: ${msg}`);
      return { ...base, status: "failed", output: null, error: msg, inputTokens: 0, outputTokens: 0, latencyMs: Date.now() - started };
    }
  }

  /** Rascunho de artigo a partir de um chamado resolvido. */
  async draftArticle(source: ArticleSource, extra = ""): Promise<GatewayResult<ArticleDraft>> {
    const base = { provider: this.provider, model: this.provider === "mock" ? "mock-article" : this.model, promptVersion: ARTICLE_PROMPT_VERSION };
    const started = Date.now();
    const usage = { inputTokens: 0, outputTokens: 0 };
    const done = (x: Pick<GatewayResult<ArticleDraft>, "status" | "output" | "error">) => ({ ...base, ...usage, ...x, latencyMs: Date.now() - started });
    if (this.provider === "mock") return done({ status: "succeeded", output: mockArticle(source), error: null });
    const finish = (o: ArticleDraft | null, stop: string | null) => {
      if (!o || o.title.trim().length < 3 || ![o.symptom, o.solution, o.steps].some((x) => x?.trim())) return done({ status: "failed", output: null, error: `unparsed:${stop}` });
      return done({ status: "succeeded", output: { ...o, title: o.title.trim().slice(0, 200), symptom: o.symptom.trim().slice(0, 5000), cause: o.cause?.trim().slice(0, 5000) || null,
        solution: o.solution.trim().slice(0, 10_000), steps: o.steps?.trim().slice(0, 10_000) || null }, error: null });
    };
    try {
      if (this.local) {
        const res = await this.local.json({ system: ARTICLE_SYSTEM + extra, user: articleUserContent(source), schema: articleDraftSchema, name: "article", maxTokens: 3000 });
        usage.inputTokens = res.inputTokens; usage.outputTokens = res.outputTokens;
        return finish(res.output, res.finish);
      }
      const res = await this.anthropic().beta.messages.parse({
        model: this.model,
        max_tokens: 8000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system: ARTICLE_SYSTEM + extra,
        messages: [{ role: "user", content: articleUserContent(source) }],
        output_config: { effort: this.effort, format: betaZodOutputFormat(articleDraftSchema) },
      });
      usage.inputTokens = res.usage.input_tokens; usage.outputTokens = res.usage.output_tokens;
      if (res.stop_reason === "refusal") return done({ status: "refused", output: null, error: res.stop_details?.category ?? "refusal" });
      return finish(res.parsed_output, res.stop_reason);
    } catch (e) {
      const msg = errorCode(e);
      this.log.warn(`rascunho de artigo falhou: ${msg}`);
      return done({ status: "failed", output: null, error: msg });
    }
  }

  /** Chat de ensino: a resposta e, se houver, a informação a guardar. */
  async teach(system: string, message: string): Promise<GatewayResult<Teach>> {
    const base = { provider: this.provider, model: this.provider === "mock" ? "mock-teach" : this.model, promptVersion: TEACH_PROMPT_VERSION };
    const started = Date.now();
    const usage = { inputTokens: 0, outputTokens: 0 };
    const done = (x: Pick<GatewayResult<Teach>, "status" | "output" | "error"> & { model?: string }) => ({ ...base, ...usage, ...x, latencyMs: Date.now() - started });
    if (this.provider === "mock") return done({ status: "succeeded", output: mockTeach(message), error: null });
    try {
      if (this.local) {
        const res = await this.local.json({ system, user: message, schema: teachSchema, name: "teach", maxTokens: 700 });
        usage.inputTokens = res.inputTokens; usage.outputTokens = res.outputTokens;
        return res.output ? done({ model: res.model, status: "succeeded", output: res.output, error: null })
          : done({ model: res.model, status: "failed", output: null, error: `unparsed:${res.finish}` });
      }
      const res = await this.anthropic().beta.messages.parse({
        model: this.model, max_tokens: 2000, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default", system,
        messages: [{ role: "user", content: message }], output_config: { effort: this.effort, format: betaZodOutputFormat(teachSchema) },
      });
      usage.inputTokens = res.usage.input_tokens; usage.outputTokens = res.usage.output_tokens;
      if (res.stop_reason === "refusal") return done({ status: "refused", output: null, error: res.stop_details?.category ?? "refusal" });
      return res.parsed_output ? done({ model: res.model, status: "succeeded", output: res.parsed_output, error: null })
        : done({ status: "failed", output: null, error: `unparsed:${res.stop_reason}` });
    } catch (e) {
      const msg = errorCode(e);
      this.log.warn(`chat de ensino falhou: ${msg}`);
      return done({ status: "failed", output: null, error: msg });
    }
  }

  /** Proposta de uma etapa de fluxo: resposta e mudanças no chamado, para uma pessoa aprovar. */
  async propose(input: FlowProposalInput, extra = ""): Promise<GatewayResult<FlowProposal>> {
    const base = { provider: this.provider, model: this.provider === "mock" ? "mock-flow" : this.model, promptVersion: FLOW_PROMPT_VERSION };
    const started = Date.now();
    const usage = { inputTokens: 0, outputTokens: 0 };
    const done = (x: Pick<GatewayResult<FlowProposal>, "status" | "output" | "error"> & { model?: string }) => ({ ...base, ...usage, ...x, latencyMs: Date.now() - started });
    if (this.provider === "mock") return done({ status: "succeeded", output: mockFlowProposal(input), error: null });
    try {
      if (this.local) {
        const res = await this.local.json({ system: FLOW_SYSTEM + extra, user: flowUserContent(input), schema: flowProposalSchema, name: "flow_proposal", maxTokens: 1500 });
        usage.inputTokens = res.inputTokens; usage.outputTokens = res.outputTokens;
        return res.output ? done({ model: res.model, status: "succeeded", output: { ...res.output, confidence: clamp01(res.output.confidence) }, error: null })
          : done({ model: res.model, status: "failed", output: null, error: `unparsed:${res.finish}` });
      }
      const res = await this.anthropic().beta.messages.parse({
        model: this.model,
        max_tokens: 4000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system: [{ type: "text", text: FLOW_SYSTEM + extra, cache_control: { type: "ephemeral" } }],
        messages: [{ role: "user", content: flowUserContent(input) }],
        output_config: { effort: this.effort, format: betaZodOutputFormat(flowProposalSchema) },
      });
      usage.inputTokens = res.usage.input_tokens; usage.outputTokens = res.usage.output_tokens;
      if (res.stop_reason === "refusal") return done({ status: "refused", output: null, error: res.stop_details?.category ?? "refusal" });
      if (!res.parsed_output) return done({ status: "failed", output: null, error: `unparsed:${res.stop_reason}` });
      return done({ model: res.model, status: "succeeded", output: { ...res.parsed_output, confidence: clamp01(res.parsed_output.confidence) }, error: null });
    } catch (e) {
      const msg = errorCode(e);
      this.log.warn(`etapa de fluxo falhou: ${msg}`);
      return done({ status: "failed", output: null, error: msg });
    }
  }

  /** Conversa com ferramentas e resposta em streaming. Texto parcial sai por onText; o retorno traz o texto inteiro. */
  async chat(request: ChatRequest): Promise<GatewayResult<string>> {
    // Nenhum número de chamado inventado chega à tela, à voz ou ao histórico.
    const guard = ticketNumberGuard(request);
    const r: ChatRequest = { ...request, run: guard.run };
    const base = { provider: this.provider, model: this.provider === "mock" ? "mock-assistant" : this.model, promptVersion: r.promptVersion };
    const started = Date.now();
    const usage = { inputTokens: 0, outputTokens: 0 };
    const done = (x: Pick<GatewayResult<string>, "status" | "output" | "error"> & { model?: string }) => {
      const clean = guard.end();
      return { ...base, ...usage, ...x, output: x.output === null ? null : clean, latencyMs: Date.now() - started };
    };
    let text = "";
    const emit = (delta: string) => { text += delta; guard.push(delta); };
    try {
      if (this.provider === "mock") {
        await mockChat({ ...r, onText: emit });
        return done({ status: "succeeded", output: text, error: null });
      }
      if (this.local) {
        const { model, finish } = await this.local.chat(r, MAX_ROUNDS, usage, emit);
        const ok = finish === "stop" && text.trim() !== "";
        return done({ model, status: ok ? "succeeded" : "failed", output: text || null, error: ok ? null : `stop:${finish}` });
      }
      const messages: Anthropic.Beta.BetaMessageParam[] = r.history.map((m) => ({ role: m.role, content: m.content }));
      for (let round = 1; ; round++) {
        let fresh = true; // texto de uma nova rodada começa em outro parágrafo
        const stream = this.anthropic().beta.messages.stream({
          model: this.model,
          max_tokens: 16_000,
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
          cache_control: { type: "ephemeral" },
          system: [{ type: "text", text: r.system, cache_control: { type: "ephemeral" } }, { type: "text", text: r.context }],
          tools: r.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema as Anthropic.Beta.BetaTool.InputSchema })),
          tool_choice: { type: round < MAX_ROUNDS ? "auto" : "none" },
          messages,
          output_config: { effort: this.effort },
        }, { signal: r.signal });
        stream.on("text", (delta) => {
          emit(fresh && text ? `\n\n${delta}` : delta);
          fresh = false;
        });
        const res = await stream.finalMessage();
        usage.inputTokens += res.usage.input_tokens + (res.usage.cache_read_input_tokens ?? 0) + (res.usage.cache_creation_input_tokens ?? 0);
        usage.outputTokens += res.usage.output_tokens;
        if (res.stop_reason === "refusal") return done({ status: "refused", output: text || null, error: res.stop_details?.category ?? "refusal" });
        const content = usableBlocks(res.content);
        const calls = content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
        if (res.stop_reason !== "tool_use" || !calls.length) {
          const ok = res.stop_reason === "end_turn" && text.trim() !== "";
          return done({ model: res.model, status: ok ? "succeeded" : "failed", output: text || null, error: ok ? null : `stop:${res.stop_reason}` });
        }
        const results = await Promise.all(calls.map(async (c): Promise<Anthropic.Beta.BetaToolResultBlockParam> => {
          const out = await r.run(c.name, c.input);
          return { type: "tool_result", tool_use_id: c.id, content: out.content, is_error: out.isError };
        }));
        messages.push({ role: "assistant", content: content as Anthropic.Beta.BetaContentBlockParam[] }, { role: "user", content: results });
      }
    } catch (e) {
      const msg = r.signal.aborted ? "aborted" : errorCode(e);
      if (msg !== "aborted") this.log.warn(`assistente falhou: ${msg}`);
      return done({ status: "failed", output: text || null, error: msg });
    }
  }
}
