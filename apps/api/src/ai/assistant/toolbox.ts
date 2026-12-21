import { HttpException, Logger } from "@nestjs/common";
import { z } from "zod";
import type { Proposal, Ref, ToolResult, ToolSpec } from "./assistant.types.js";

export interface Tool<S extends z.ZodObject = z.ZodObject> { description: string; schema: S; run(input: z.infer<S>): Promise<unknown> }
export const tool = <S extends z.ZodObject>(t: Tool<S>) => t as unknown as Tool;
/** Erro que o modelo deve ler e corrigir (dado faltando, id errado). */
export class ToolError extends Error {}

/** Ferramentas de uma mensagem: o que foi consultado e proposto fica aqui até a resposta ser gravada. */
export interface Toolbox { specs: ToolSpec[]; run(name: string, input: unknown): Promise<ToolResult>; refs: Map<string, Ref>; proposals: Proposal[] }

const log = new Logger("AssistantTools");
export type Tools = Record<string, Tool>;

export function makeToolbox(build: (ref: (r: Ref) => void, propose: (p: Proposal) => void) => Tools): Toolbox {
  const refs = new Map<string, Ref>();
  const proposals: Proposal[] = [];
  const tools = build((r) => { refs.set(`${r.kind}:${r.id}`, r); }, (p) => { proposals.push(p); });
  return {
    refs, proposals,
    specs: Object.entries(tools).map(([name, t]) => {
      const { $schema: _s, ...inputSchema } = z.toJSONSchema(t.schema, { io: "input" }) as Record<string, unknown>;
      return { name, description: t.description, inputSchema };
    }),
    run: async (name, input) => {
      const fail = (error: string, detail?: unknown) => ({ content: JSON.stringify({ error, detail }), isError: true });
      const t = Object.hasOwn(tools, name) ? tools[name] : undefined;
      if (!t) return fail("unknown_tool");
      const parsed = t.schema.safeParse(input ?? {});
      if (!parsed.success) return fail("invalid_input", parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`));
      try {
        return { content: JSON.stringify(await t.run(parsed.data)), isError: false };
      } catch (e) {
        if (e instanceof ToolError) return fail(e.message);
        if (e instanceof HttpException) return fail("refused", e.getResponse());
        log.error(`ferramenta ${name} falhou`, e instanceof Error ? e.stack : String(e));
        return fail("tool_failed");
      }
    },
  };
}
