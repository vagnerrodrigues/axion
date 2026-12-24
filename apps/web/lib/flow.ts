import type { FormField } from "./flow-editor";
import { ApiError, api, type Priority, type Role } from "@/lib/desk/api";

export { splitError, took } from "./flow-format";

/** Tipos e chamadas do AXION Flow. Contrato em docs/api.md. */
export const TRIGGERS = ["manual", "ticket.created", "ticket.status_changed", "ticket.updated", "ticket.message_added", "sla.warning", "sla.breached", "form.submitted", "webhook.received"] as const;
export type Trigger = (typeof TRIGGERS)[number];
/** Processo começa por formulário e vive sem chamado; automação reage ao Desk ou a outro sistema. */
export type FlowKind = "process" | "automation";
/** Telas de desenho de cada tipo, cada um na sua área do menu. */
export const flowBase = (kind: FlowKind) => (kind === "process" ? "/processes" : "/flows");
export type FlowStatus = "draft" | "active" | "paused" | "archived";
export const RUN_STATUSES = ["running", "completed", "failed", "cancelled"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export interface FlowIssue { code: string; nodeId?: string; detail?: string }
export interface FlowRow {
  id: string; kind: FlowKind; name: string; description: string | null; status: FlowStatus; triggerType: Trigger | null; triggerConfig: Record<string, unknown> | null;
  /** Chave do link público, se estiver ligado; só a gestão recebe. */
  linkKey: string | null;
  /** Processo mantido por um formulário com aprovação. */
  formId: string | null;
  rev: number; version: number | null; publishedAt: string | null; createdAt: string; updatedAt: string;
  running: number; failed: number; completed: number; lastRunAt: string | null;
}
export interface FlowVersion { id: string; version: number; publishedAt: string; publishedBy: string | null }
export interface Flow extends Omit<FlowRow, "running" | "failed" | "completed" | "lastRunAt"> {
  draftXml: string; hasUnpublishedChanges: boolean; versions: FlowVersion[]; issues: FlowIssue[];
  /** Processos que iniciam este por uma etapa. */
  usedBy: { id: string; name: string }[];
}
/** O que um processo pede para começar, os dados que junta e como pode terminar. */
export interface Contract { id: string; name: string; start: FormField[]; fields: FormField[]; ends: { id: string; name: string | null }[] }
export interface FlowTemplate { key: string; name: string; description: string }

/** Caminho do caso no desenho: setas já percorridas, as que levam aonde ele está, etapas visitadas e as que esperam. */
export interface Trail { done: string[]; now: string[]; nodes: string[]; at: string[] }

/** De onde veio o pedido: a equipe, o portal do cliente ou um link público. */
export type Origin = "team" | "portal" | "link";
export interface FlowAccess { portal: boolean; link: boolean; linkKey: string | null; showSteps: boolean; showMap: boolean; showPeople: boolean; showAnswers: boolean; message: string | null; active: boolean; issues: FlowIssue[]; /** Etapas marcadas para o cliente ler. */ shared: string[] }
export type WaitKind = "action" | "timer" | "task" | "message" | "approval" | "call";
/** Onde o caso está: etapa, com quem, desde quando e até quando. */
export interface Waiting { name: string | null; kind: WaitKind; nodeId: string; since: string; dueAt: string | null; owner: string | null; role: Role | null; external: boolean; /** Número do caso aberto por esta etapa. */ child: number | null }
/** Caso ligado a outro: o que ele iniciou ou o que iniciou ele. */
export interface CaseLink { id: string; number: number | null; title: string | null; flowName: string; status: RunStatus; startedAt: string; finishedAt: string | null }
export interface RunRow {
  id: string; kind: FlowKind; number: number | null; title: string | null; startedBy: string | null; origin: Origin; requesterCompany: string | null; flowId: string; flowName: string; version: number; status: RunStatus; triggerType: string;
  ticketId: string | null; ticketNumber: number | null; ticketSubject: string | null; error: string | null; startedAt: string; finishedAt: string | null;
  waitingOn: Waiting[] | null;
}
export interface RunStep {
  id: string; nodeId: string | null; nodeName: string | null; nodeType: string | null; event: "entered" | "completed" | "failed" | "retried" | "overdue" | "cancelled" | "reassigned";
  detail: Record<string, unknown> | null; actorName: string | null; createdAt: string;
}
export interface RunJob {
  id: string; nodeId: string; nodeName: string | null; kind: WaitKind; taskType: string | null; status: "queued" | "running" | "waiting" | "failed"; attempts: number;
  runAfter: string | null; dueAt: string | null; overdueAt: string | null; assigneeRole: Role | null; external: boolean; assigneeName: string | null; messageName: string | null; error: string | null; createdAt: string;
}
/** Pessoa e empresa guardam o nome da época em que foram escolhidas. */
export type CaseData = Record<string, unknown>;
export interface Collected { data: CaseData; totals: Record<string, Record<string, number>>; fields: FormField[]; currency: string }
export interface StartForm { id: string; name: string; description: string | null; form: FormField[]; currency: string }
export interface FormError { field: string; code: "required" | "invalid" | "min" | "max" | "too_long" | "unknown"; detail?: string | number }
/** Registro que o caso criou ou propõe mudar; `changes` enquanto a mudança espera. */
export type Changes = Record<string, [unknown, unknown]>;
export interface CaseRecord { id: string; formId: string; number: number; title: string; change: boolean; changes: Changes | null }
export interface Run extends Omit<RunRow, "waitingOn">, Collected { requesterEmail: string | null; record: CaseRecord | null; xml: string; trail: Trail; steps: RunStep[]; jobs: RunJob[]; parent: CaseLink | null; children: (CaseLink & { jobId: string })[] }
export interface Runs { items: RunRow[]; nextBefore: string | null }

export interface FlowTask {
  id: string; kind: FlowKind; caseNumber: number | null; caseTitle: string | null; hasForm: boolean; instanceId: string; flowId: string; flowName: string; name: string | null; instructions: string | null; outcomes: { key: string; label: string; commentRequired?: boolean }[] | null;
  assigneeId: string | null; assigneeTeamId: string | null; assigneeName: string | null; assigneeRole: Role | null; /** Espera quem pediu, que não é da equipe. */ external: boolean; origin: Origin; dueAt: string | null; overdueAt: string | null; createdAt: string;
  ticketId: string | null; ticketNumber: number | null; ticketSubject: string | null; canComplete: boolean; canReassign: boolean;
  /** O desenho não deixa quem pediu decidir esta etapa. */
  ownRequest: boolean; answer: string | null; finishedAt: string | null;
}
/** Arquivo de um campo, já enviado. */
export interface CaseFile { id: string; name: string; size: number }
export interface TaskDetail extends FlowTask, Collected { record: CaseRecord | null; xml: string; trail: Trail; form: FormField[]; /** Quem pediu pode ler os campos e o comentário. */ shared: boolean; startedAt: string; startedBy: string | null; notes: { id: string; task: string | null; answer: string | null; comment: string; by: string | null; at: string }[] }

/** Tempos em segundos corridos; `share` é a parte do tempo total do processo gasta na etapa. */
export interface StepStat { nodeId: string; name: string | null; kind: WaitKind; open: number; late: number; oldest: string | null; done: number; doneLate: number; avg: number | null; p90: number | null; share: number }
export interface ProcessStat {
  id: string; name: string; status: FlowStatus; open: number; late: number; failed: number; started: number; completed: number; avg: number | null; prevCompleted: number; prevAvg: number | null;
  slowest: { nodeId: string; name: string | null; share: number; open: number } | null;
}
export interface ProcessInsights extends ProcessStat { version: number; xml: string; steps: StepStat[]; owners: { name: string | null; role: Role | null; team: boolean; external: boolean; open: number; late: number; oldest: string }[] }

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
  data: { flowName?: string; ticketNumber?: number; caseNumber?: number; error?: string; escalated?: boolean };
}
export interface Notices { items: Notice[]; unread: number }

export const isTrigger = (s: string | null): s is Trigger => (TRIGGERS as readonly string[]).includes(s ?? "");
export const canManageFlows = (role: Role | null | undefined) => role === "admin" || role === "manager";
/** Quem distribui o trabalho vê os tempos e com quem está cada etapa. */
export const canSeeInsights = (role: Role | null | undefined) => canManageFlows(role) || role === "coordinator";
export const errorCode = (e: unknown) => (e instanceof ApiError ? e.code : "error");

export const flowApi = {
  complete: (id: string, outcome: string | undefined, comment: string, data?: CaseData) => api.post(`flows/tasks/${id}/complete`, { outcome, comment: comment.trim() || undefined, data }),
  reassign: (id: string, to: string, comment?: string) => api.post(`flows/tasks/${id}/reassign`, { to, comment: comment?.trim() || undefined }),
  upload: (file: File) => api.upload<CaseFile>(`flows/files?name=${encodeURIComponent(file.name)}`, file),
  fileUrl: (id: string) => api.url(`flows/files/${id}`),
  start: (id: string, data: CaseData) => api.post<{ instanceId: string; number: number; title: string }>(`flows/${id}/start`, { data }),
  run: (id: string, ticketId: string) => api.post<{ instanceId: string }>(`flows/${id}/run`, { ticketId }),
};
