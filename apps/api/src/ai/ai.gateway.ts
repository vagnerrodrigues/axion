import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { Injectable, Logger } from "@nestjs/common";
import { mockTriage, TRIAGE_PROMPT_VERSION, TRIAGE_SYSTEM, triageSchema, triageUserContent, type Triage, type TriageInput } from "./triage.js";

export type AiProvider = "anthropic" | "mock" | "off";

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

  constructor() {
    const env = (process.env.AI_PROVIDER || undefined) as AiProvider | undefined;
    this.provider = env ?? (process.env.ANTHROPIC_API_KEY ? "anthropic" : "off");
    this.model = this.provider === "mock" ? "mock-triage" : (process.env.AI_MODEL || "claude-opus-5-5");
    this.effort = ((process.env.AI_EFFORT || undefined) as "low" | "medium" | "high" | undefined) ?? "low";
  }

  get enabled() { return this.provider !== "off"; }

  private anthropic() {
    // A SDK lê ANTHROPIC_API_KEY do ambiente; nunca passa pelo código.
    this.client ??= new Anthropic({ timeout: 60_000, maxRetries: 2 });
    return this.client;
  }

  async triage(input: TriageInput): Promise<GatewayResult<Triage>> {
    const base = { provider: this.provider, model: this.model, promptVersion: TRIAGE_PROMPT_VERSION };
    const started = Date.now();
    if (this.provider === "mock") {
      return { ...base, status: "succeeded", output: mockTriage(input), error: null, inputTokens: 0, outputTokens: 0, latencyMs: Date.now() - started };
    }
    try {
      const res = await this.anthropic().beta.messages.parse({
        model: this.model,
        max_tokens: 4000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system: [{ type: "text", text: TRIAGE_SYSTEM, cache_control: { type: "ephemeral" } }],
        messages: [{ role: "user", content: triageUserContent(input) }],
        output_config: { effort: this.effort, format: betaZodOutputFormat(triageSchema) },
      });
      const usage = { inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens, latencyMs: Date.now() - started };
      if (res.stop_reason === "refusal") {
        return { ...base, ...usage, status: "refused", output: null, error: res.stop_details?.category ?? "refusal" };
      }
      if (!res.parsed_output) return { ...base, ...usage, status: "failed", output: null, error: `unparsed:${res.stop_reason}` };
      const out = res.parsed_output;
      return { ...base, ...usage, model: res.model, status: "succeeded", output: { ...out, confidence: Math.min(1, Math.max(0, out.confidence)) }, error: null };
    } catch (e) {
      const msg = e instanceof Anthropic.APIError ? `api_${e.status ?? "error"}` : e instanceof Error ? e.name : "error";
      this.log.warn(`triage falhou: ${msg}`);
      return { ...base, status: "failed", output: null, error: msg, inputTokens: 0, outputTokens: 0, latencyMs: Date.now() - started };
    }
  }
}
