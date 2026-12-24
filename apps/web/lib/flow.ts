import { ApiError, api, type Priority, type Role } from "@/lib/desk/api";

export { splitError, took } from "./flow-format";

/** Tipos e chamadas do AXION Flow. Contrato em docs/api.md. */
export const TRIGGERS = ["manual", "ticket.created", "ticket.status_changed", "ticket.updated", "ticket.message_added", "sla.warning", "sla.breached", "webhook.received"] as const;
export type Trigger = (typeof TRIGGERS)[number];
export type FlowStatus = "draft" | "active" | "paused" | "archived";
export const RUN_STATUSES = ["running", "completed", "failed", "cancelled"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export interface FlowIssue { code: string; nodeId?: string; detail?: string }
export interface FlowRow {
  id: string; name: string; description: string | null; status: FlowStatus; triggerType: Trigger | null; triggerConfig: Record<string, unknown> | null;
  rev: number; version: number | null; publishedAt: string | null; createdAt: string; updatedAt: string;
  running: number; failed: number; completed: number; lastRunAt: string | null;
}
export interface FlowVersion { id: string; version: number; publishedAt: string; publishedBy: string | null }
export interface Flow extends Omit<FlowRow, "running" | "failed" | "completed" | "lastRunAt"> {
  draftXml: string; hasUnpublishedChanges: boolean; versions: FlowVersion[]; issues: FlowIssue[];
}
export interface FlowTemplate { key: string; name: string; description: string }

export type WaitKind = "action" | "timer" | "task" | "message" | "approval";
export interface RunRow {
  id: string; flowId: string; flowName: string; version: number; status: RunStatus; triggerType: string;
  ticketId: string | null; ticketNumber: number | null; ticketSubject: string | null; error: string | null; startedAt: string; finishedAt: string | null;
  waitingOn: { name: string | null; kind: WaitKind; nodeId: string }[] | null;
}
export interface RunStep {
  id: string; nodeId: string | null; nodeName: string | null; nodeType: string | null; event: "entered" | "completed" | "failed" | "retried" | "overdue" | "cancelled";
  detail: Record<string, unknown> | null; actorName: string | null; createdAt: string;
}
export interface RunJob {
  id: string; nodeId: string; nodeName: string | null; kind: WaitKind; taskType: string | null; status: "queued" | "running" | "waiting" | "failed"; attempts: number;
  runAfter: string | null; dueAt: string | null; overdueAt: string | null; assigneeRole: Role | null; assigneeName: string | null; messageName: string | null; error: string | null;
}
export interface Run extends Omit<RunRow, "waitingOn"> { xml: string; startedBy: string | null; steps: RunStep[]; jobs: RunJob[] }
export interface Runs { items: RunRow[]; nextBefore: string | null }

export interface FlowTask {
  id: string; instanceId: string; flowId: string; flowName: string; name: string | null; instructions: string | null; outcomes: { key: string; label: string }[] | null;
  assigneeName: string | null; assigneeRole: Role | null; dueAt: string | null; overdueAt: string | null; createdAt: string;
  ticketId: string | null; ticketNumber: number | null; ticketSubject: string | null; canComplete: boolean;
}

/** Proposta de uma etapa de IA, esperando (ou já com) a decisão de uma pessoa. */
export interface FlowProposal {
  id: string; status: "pending" | "approved" | "rejected" | "expired"; decidedAt: string | null; createdAt: string;
  payload: { reply: string | null; changes: { priority?: Priority; type?: string; categoryId?: string }; summary: string; rationale: string; confidence: number; flowName: string; instanceId: string };
}

/** Eventos que um destino pode receber sem fluxo. */
export const HOOK_EVENTS = ["ticket.created", "ticket.status_changed", "ticket.updated", "ticket.message_added", "sla.breached"] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];
export interface Delivery {
  id: string; event: HookEvent | "ping"; status: "queued" | "delivered" | "failed"; attempts: number; responseStatus: number | null; error: string | null;
  createdAt: string; finishedAt: string | null; ticketId: string | null; ticketNumber: number | null;
}
export interface FlowHook { hint: string; createdAt: string; lastUsedAt: string | null }
export interface WebhookEndpoint { id: string; name: string; url: string; enabled: boolean; events: HookEvent[]; createdAt: string; updatedAt: string; secret?: string }

export interface Notice {
  id: string; kind: string; title: string; body: string | null; link: string | null; readAt: string | null; createdAt: string;
  data: { flowName?: string; ticketNumber?: number; error?: string; escalated?: boolean };
}
export interface Notices { items: Notice[]; unread: number }

export const isTrigger = (s: string | null): s is Trigger => (TRIGGERS as readonly string[]).includes(s ?? "");
export const canManageFlows = (role: Role | null | undefined) => role === "admin" || role === "manager";
export const errorCode = (e: unknown) => (e instanceof ApiError ? e.code : "error");

export const flowApi = {
  complete: (id: string, outcome: string | undefined, comment: string) => api.post(`flows/tasks/${id}/complete`, { outcome, comment: comment.trim() || undefined }),
  run: (id: string, ticketId: string) => api.post<{ instanceId: string }>(`flows/${id}/run`, { ticketId }),
};
