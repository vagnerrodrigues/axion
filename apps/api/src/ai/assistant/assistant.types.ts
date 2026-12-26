import { z } from "zod";
import { portalMessageSchema, portalTicketSchema } from "../../portal/portal.js";
import { PRIORITIES, STATUSES, TYPES } from "../../desk/tickets.schemas.js";

export const LOCALES = ["pt-BR", "en", "es"] as const;
export type Locale = (typeof LOCALES)[number];

export const sendSchema = z.object({
  message: z.string().trim().min(1).max(4000),
  conversationId: z.uuid().optional(),
  locale: z.enum(LOCALES).default("pt-BR"),
  /** Tela em que a pessoa está (só o caminho), para entender "este chamado". */
  page: z.string().max(200).regex(/^\/[\w\-/]*$/).optional(),
});
export type SendInput = z.infer<typeof sendSchema>;

/** Registro que uma ferramenta devolveu: vira link na resposta e lista de fontes. */
export interface Ref {
  kind: "ticket" | "client" | "contact" | "problem" | "change";
  id: string;
  /** Como o registro é citado no texto: "#12", "PRB-3", "CHG-4" ou o nome. */
  key: string;
  label: string;
}

const change = <T extends z.ZodType>(v: T) => z.object({ from: v, to: v }).optional();

/** Conteúdo gravado em ai_approvals.payload; é relido (e revalidado) na hora de aplicar. */
export const createTicketPayload = z.object({
  ticket: z.object({
    subject: z.string().trim().min(1).max(300),
    description: z.string().max(10_000).optional(),
    type: z.enum(TYPES),
    priority: z.enum(PRIORITIES),
    clientOrgId: z.uuid().optional(),
    contactId: z.uuid().optional(),
    assigneeId: z.uuid().optional(),
  }),
  names: z.object({ client: z.string().nullable(), contact: z.string().nullable(), assignee: z.string().nullable() }),
});
export const updateTicketPayload = z.object({
  ticketId: z.uuid(),
  number: z.number().int(),
  subject: z.string(),
  changes: z.object({
    status: change(z.enum(STATUSES)),
    priority: change(z.enum(PRIORITIES)),
    type: change(z.enum(TYPES)),
    assigneeId: change(z.uuid().nullable()),
  }),
  names: z.object({ assigneeFrom: z.string().nullable(), assigneeTo: z.string().nullable() }),
});
export type CreateTicketPayload = z.infer<typeof createTicketPayload>;
export type UpdateTicketPayload = z.infer<typeof updateTicketPayload>;

/** Propostas do portal: só o que o próprio cliente já pode fazer pela tela dele. */
export const PORTAL_TYPES = ["incident", "service_request", "question"] as const;
export const portalCreatePayload = z.object({ ticket: portalTicketSchema.extend({ type: z.enum(PORTAL_TYPES).default("incident") }), locale: z.enum(LOCALES).default("pt-BR") });
export const portalReplyPayload = z.object({ ticketId: z.uuid(), number: z.number().int(), subject: z.string(), message: portalMessageSchema });

export const portalResolvePayload = z.object({ ticketId: z.uuid(), number: z.number().int(), subject: z.string(), note: z.string().trim().min(1).max(10_000) });
export const addNotePayload = z.object({ ticketId: z.uuid(), number: z.number().int(), subject: z.string(), note: z.string().trim().min(1).max(10_000) });

export type Proposal =
  | { action: "portal.create_ticket"; payload: z.infer<typeof portalCreatePayload> }
  | { action: "portal.reply"; payload: z.infer<typeof portalReplyPayload> }
  | { action: "portal.resolve"; payload: z.infer<typeof portalResolvePayload> }
  | { action: "assistant.add_note"; payload: z.infer<typeof addNotePayload> }
  | { action: "assistant.create_ticket"; payload: CreateTicketPayload }
  | { action: "assistant.update_ticket"; payload: UpdateTicketPayload };

export interface ToolResult { content: string; isError: boolean }
export interface ToolSpec { name: string; description: string; inputSchema: Record<string, unknown> }

export interface ProposalState { action: string; status: string; summary: string }

/** O que o gateway precisa para conversar. Quem chama não conhece o SDK do provedor. */
export interface ChatRequest {
  /** Instruções fixas (prefixo com cache). */
  system: string;
  promptVersion: string;
  /** Contexto da vez: data, pessoa, tela. Fica depois do cache. */
  context: string;
  history: { role: "user" | "assistant"; content: string }[];
  locale: Locale;
  /** Situação das propostas da conversa; o modelo a recebe em `context`, a demonstração lê daqui. */
  proposals?: ProposalState[];
  tools: ToolSpec[];
  run(name: string, input: unknown): Promise<ToolResult>;
  onText(delta: string): void;
  signal: AbortSignal;
}

export interface MessageMeta { status?: "ok" | "failed" | "refused"; error?: string; tools?: string[]; refs?: Ref[]; trace?: Trace }

/** Modo treinamento: por que a IA respondeu assim. Nada disso é aplicado: `proposals` é o que o cliente confirmaria. */
export interface Trace {
  calls: { name: string; input: unknown; ok: boolean; output: string }[];
  proposals: { action: string; payload: unknown }[];
  guidance: string[];
  model: string; latencyMs: number; inputTokens: number; outputTokens: number;
}

export type AssistantEvent =
  | { type: "start"; conversationId: string; title: string }
  | { type: "tool"; name: string }
  | { type: "text"; delta: string }
  | { type: "done"; message: unknown }
  | { type: "error"; code: string };

export const feedbackSchema = z.object({ helped: z.boolean(), correction: z.string().trim().max(2000).optional() });
export type FeedbackInput = z.infer<typeof feedbackSchema>;
