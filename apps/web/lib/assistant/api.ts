import { API_INIT, API_URL } from "@/lib/auth/adapter";
import { ApiError, type Priority, type Status } from "@/lib/desk/api";
import { splitEvents, type Ref } from "./text";

type Change<T> = { from: T; to: T };
interface ProposalBase { id: string; status: "pending" | "approved" | "rejected" | "expired"; result: { ticketId: string; number: number } | null }
export type Proposal = ProposalBase & (
  | { action: "portal.create_ticket"; payload: { ticket: { subject: string; description?: string; priority: Priority; type?: "incident" | "service_request" | "question" } } }
  | { action: "portal.reply"; payload: { ticketId: string; number: number; subject: string; message: { body: string } } }
  | {
    action: "assistant.create_ticket";
    payload: {
      ticket: { subject: string; description?: string; type: string; priority: Priority };
      names: { client: string | null; contact: string | null; assignee: string | null };
    };
  }
  | {
    action: "assistant.update_ticket";
    payload: {
      ticketId: string; number: number; subject: string;
      changes: { status?: Change<Status>; priority?: Change<Priority>; type?: Change<string>; assigneeId?: Change<string | null> };
      names: { assigneeFrom: string | null; assigneeTo: string | null };
    };
  });
export interface AssistantFeedback { helped: boolean; correction: string | null }
export interface AssistantMessage {
  feedback?: AssistantFeedback | null;
  id: string; role: "user" | "assistant"; content: string; createdAt?: string;
  meta: { status?: "ok" | "failed" | "refused"; error?: string; tools?: string[]; refs?: Ref[] };
  proposals: Proposal[];
}
export interface ConversationSummary { id: string; title: string; updatedAt: string }
export interface AiStatus { /** Nome definido em Configurações; null = "Assistente AXION". */ assistantName?: string | null; enabled: boolean; moduleEnabled: boolean; /** false = ligada, mas o modelo não responde agora. */ available: boolean; provider: "local" | "anthropic" | "mock" | "off" }

export type AssistantEvent =
  | { type: "start"; conversationId: string; title: string }
  | { type: "tool"; name: string }
  | { type: "text"; delta: string }
  | { type: "done"; message: AssistantMessage }
  | { type: "error"; code: string };

/** Quem conversa: a equipe ou o cliente no portal. Muda as rotas da API e os links. */
export type Audience = "staff" | "portal";
export const ROUTES = {
  staff: { status: "ai/status", chat: "ai/assistant", proposals: "ai/approvals", base: "" },
  portal: { status: "portal/assistant/status", chat: "portal/assistant", proposals: "portal/assistant/proposals", base: "/portal" },
} as const satisfies Record<Audience, Record<"status" | "chat" | "proposals" | "base", string>>;

/** Avisa as telas abertas que um dado mudou pela conversa (ex.: o chamado que está na tela). */
export const DATA_CHANGED = "axion:data-changed";

/** Envia a pergunta e entrega os eventos conforme chegam. Sem `done` nem `error`, a conexão caiu. */
export async function sendMessage(audience: Audience, body: { message: string; conversationId?: string; locale: string; page?: string },
  onEvent: (e: AssistantEvent) => void, signal: AbortSignal) {
  let res: Response;
  try {
    res = await fetch(`${API_URL}/v1/${ROUTES[audience].chat}/messages`, { ...API_INIT, method: "POST", body: JSON.stringify(body), signal });
  } catch {
    throw new ApiError(0, "network", null);
  }
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, (data as { code?: string }).code ?? "error", data);
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "", finished = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const { events, rest } = splitEvents(buffer + value);
      buffer = rest;
      for (const e of events as AssistantEvent[]) {
        if (e.type === "done" || e.type === "error") finished = true;
        onEvent(e);
      }
    }
  } catch {
    throw new ApiError(0, "network", null);
  }
  if (!finished) throw new ApiError(0, "network", null);
}
