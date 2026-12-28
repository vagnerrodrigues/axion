import { API_INIT, API_URL } from "@/lib/auth/adapter";

export class ApiError extends Error {
  constructor(public status: number, public code: string, public body: unknown) {
    super(code);
  }
}

type Init = { credentials: RequestCredentials; headers: Record<string, string> };
async function request<T>(init: Init, method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}/v1/${path}`, { ...init, method, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, "network", null);
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as { code?: string }).code ?? "error", data);
  return data as T;
}

const client = (init: Init) => ({
  get: <T,>(p: string) => request<T>(init, "GET", p),
  post: <T,>(p: string, b: unknown) => request<T>(init, "POST", p, b),
  patch: <T,>(p: string, b: unknown) => request<T>(init, "PATCH", p, b),
  put: <T,>(p: string, b: unknown) => request<T>(init, "PUT", p, b),
  del: (p: string) => request<void>(init, "DELETE", p),
  /** Envia um arquivo como corpo bruto (anexos). */
  upload: async <T,>(p: string, file: File): Promise<T> => {
    let res: Response;
    try {
      res = await fetch(`${API_URL}/v1/${p}`, {
        ...init, method: "POST", body: file,
        headers: { ...init.headers, "Content-Type": "application/octet-stream", "x-file-type": file.type || "application/octet-stream" },
      });
    } catch {
      throw new ApiError(0, "network", null);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, res.status === 413 ? "file_too_large" : (data as { code?: string }).code ?? "error", data);
    return data as T;
  },
  url: (p: string) => `${API_URL}/v1/${p}`,
});

export const api = client(API_INIT);
/** Páginas abertas a quem não tem conta: a sessão de quem por acaso está logado não vai junto. */
export const publicApi = client({ credentials: "omit", headers: { "Content-Type": "application/json" } });

export type Priority = "critical" | "high" | "medium" | "low";
export type Status = "new" | "open" | "pending_customer" | "pending_vendor" | "on_hold" | "resolved" | "closed" | "cancelled";
export const PRIORITIES: Priority[] = ["critical", "high", "medium", "low"];
export const STATUSES: Status[] = ["new", "open", "pending_customer", "pending_vendor", "on_hold", "resolved", "closed", "cancelled"];

export interface TicketRow {
  id: string; number: number; subject: string; status: Status; priority: Priority; type: string; channel: string;
  clientOrgId: string | null; assigneeId: string | null; contractId: string | null;
  contactId?: string | null; clientName?: string | null; contactName?: string | null;
  resolutionDueAt: string | null; firstResponseDueAt: string | null; firstRespondedAt: string | null;
  resolutionBreached: boolean; firstResponseBreached: boolean; createdAt: string; version: number;
  /** Tipo cadastrado pela organização; sem ele vale o nome padrão de `type`. */
  typeId?: string | null; typeName?: string | null;
  /** Caminho completo: "SAP › Compras". */
  categoryName?: string | null;
  /** Sugestão da triagem esperando decisão. */
  suggestion?: { approvalId: string; priority: Priority; type: string; category: string | null; confidence: number } | null;
}
export interface Attachment { id: string; fileName: string; contentType: string; sizeBytes: number }
export interface Message {
  id: string; visibility: "public" | "internal"; authorType: string; authorId: string | null; authorName?: string | null;
  body: string; createdAt: string; attachments?: Attachment[];
}
export interface TimeEntry {
  id: string; minutes: number; workDate: string; billable: boolean; description: string | null; identityId: string;
  authorName?: string | null; createdAt?: string; invoicedAt?: string | null;
  /** Mensagem que gerou o apontamento (mesmo envio). */
  messageId?: string | null;
  /** Dentro de período de contrato fechado: não pode mais ser editado nem excluído. */
  locked?: boolean;
}
export interface TicketRef { id: string; number: number; subject: string; status: Status }
export interface TicketDetail extends TicketRow {
  related: TicketRef | null; followUps: TicketRef[];
  description: string | null; slaPausedAt: string | null; resolvedAt: string | null; tags: string[];
  messages: Message[]; timeEntries: TimeEntry[];
  client: { id: string; name: string; taxId?: string | null } | null;
  category?: { id: string; name: string } | null;
  team?: { id: string; name: string } | null;
  teamId?: string | null; categoryId?: string | null;
  /** Última vez que o solicitante abriu o chamado no portal ("lida às"). */
  requesterReadAt?: string | null;
  contract?: { id: string; code: string; name: string; type: string } | null;
  contact: { id: string; name: string; email: string | null; phone: string | null; jobTitle: string | null; isVip: boolean; clientOrgId: string } | null;
  /** ITSM: requisição aberta pelo catálogo, aprovações e problemas ligados. */
  customFields: { catalog?: { itemId: string; name: string }; answers?: Record<string, unknown> } | null;
  approvalStatus: "none" | "pending" | "approved" | "rejected";
  catalogItem: { id: string; name: string; fields: { key: string; label: string; type: string }[] } | null;
  approvals: { id: string; approverId: string; approverName: string; status: "pending" | "approved" | "rejected"; comment: string | null; decidedAt: string | null }[];
  problems: { id: string; number: number; title: string; status: string }[];
}
export interface Client { id: string; name: string; domain: string | null; taxId: string | null; status: string; tier: string | null; slaPolicyId?: string | null }
export interface Contract {
  id: string; clientOrgId: string; code: string; name: string; type: string; status: string; startsOn: string; endsOn: string | null;
  slaPolicyId?: string | null; hoursIncluded: string | null; recurringFee?: string | null; hourlyRate?: string | null; overageRate?: string | null; currency: string;
}
/** Pessoa de uma empresa cliente (solicitante/contato). */
export interface Contact {
  id: string; clientOrgId: string; name: string; email: string | null; phone: string | null; jobTitle: string | null; isVip: boolean;
  locale: "pt-BR" | "en" | "es" | null; status: "active" | "inactive"; openTickets: number; clientName?: string; portalAccess?: "active" | "invited" | "none";
}
export interface UnlinkedRequester { identityId: string; name: string; email: string; deactivatedAt: string | null; mfa: boolean }
export interface ContactDetail extends Contact {
  portal: { status: "none" | "invited" | "active"; invitedAt?: string; expiresAt?: string };
  clientName: string;
  tickets: { id: string; number: number; subject: string; status: Status; priority: Priority; clientOrgId: string | null; createdAt: string }[];
}
export interface ClientDetail extends Client { contacts: Contact[]; contracts: Contract[] }
export interface Usage {
  contractId: string; period: { from: string; to: string }; totalHours: number; billableHours: number;
  hoursIncluded: number | null; usageRatio: number | null; alert: "ok" | "warning" | "exceeded" | null;
  revenue?: string; cost?: string; margin?: string; currency?: string;
}
export interface SlaTarget { priority: Priority; firstResponseMinutes: number; resolutionMinutes: number }
export interface SlaPolicy {
  id: string; name: string; isDefault: boolean; calendarId: string | null;
  calendar: { name: string; timezone: string; hours: Record<string, [string, string][]> } | null;
  targets: SlaTarget[];
}
export interface AiTriageOutput {
  summary: string; priority: Priority; type: string; category: string | null; language: string;
  suggestedReply: string; confidence: number; categoryConfidence?: number; rationale: string;
}
export interface AiRun { id: string; status: "succeeded" | "failed" | "refused"; model: string; provider: string; output: AiTriageOutput | null; error: string | null; createdAt: string; latencyMs: number }
export interface AiApproval {
  id: string; runId: string; action: string; status: "pending" | "approved" | "rejected" | "expired";
  payload: { priority: Priority; type: string; categoryId: string | null }; decidedAt: string | null; createdAt: string;
}
export interface TicketAi { enabled: boolean; moduleEnabled?: boolean; provider: string; model: string | null; runs: AiRun[]; approvals: AiApproval[];
  /** Triagem automática da abertura (null = não entrou na fila). */
  job?: { status: "queued" | "running" | "done" | "skipped" | "failed"; reason: string | null } | null;
  /** A categoria atual foi gravada pela IA, sem aprovação. */
  autoCategory?: boolean;
}
export interface Cockpit {
  timezone: string;
  tickets: {
    open: number; unassigned: number; mine: number; openedToday: number; closedToday: number;
    openedMonth: number; closedMonth: number; breached: number; dueSoon: number; total: number;
    byPriority: Record<Priority, number>;
  };
  clients: { active: number; total: number };
  hours: { today: number; month: number; monthBillable: number; monthMine: number; prevMonthToDate: number };
  /** Tempo corrido de criação até resolução, últimos 30 dias x 30 anteriores (minutos). */
  resolution: { avgMinutes: number | null; prevAvgMinutes: number | null; resolved: number };
  /** Avaliações (nota 1-5) dos chamados resolvidos em 30 dias; positive = notas 4 e 5. */
  csat: { rated: number; positive: number | null; average: number | null; prevRated: number; prevPositive: number | null };
  ai: { pendingApprovals: number };
  series: { day: string; opened: number; closed: number }[];
  /** 90 dias; backlog (ativos no fim do dia) só nos últimos 14. */
  history: { day: string; opened: number; closed: number; hours: number; backlog: number | null }[];
  topClients: { id: string; name: string; open: number; breached: number; critical: number; trend: number[] }[];
  urgent: { id: string; number: number; subject: string; priority: Priority; status: Status; resolutionDueAt: string; resolutionBreached: boolean }[];
  attention: AttentionItem[];
}
export type AttentionReason = "breached" | "due_soon" | "critical" | "unassigned" | "waiting";
export interface AttentionItem {
  id: string; number: number; subject: string; priority: Priority; status: Status; createdAt: string;
  resolutionDueAt: string | null; assigneeId: string | null; clientName: string | null; reason: AttentionReason;
}

// ---- Equipe e administração ----
export type Role = "admin" | "manager" | "coordinator" | "technician" | "requester";
export const ROLES: Role[] = ["admin", "manager", "coordinator", "technician", "requester"];
export interface Person { identityId: string; name: string; role: Role }
export interface Member { identityId: string; name: string; email: string; role: Role; deactivatedAt: string | null; createdAt: string; mfa: boolean }
export interface Invitation { id: string; email: string; role: Role; contactId?: string | null; expiresAt: string; createdAt: string; token?: string }
export interface Team { id: string; name: string; description: string | null; members: { identityId: string; isLead: boolean }[] }
export interface Category { id: string; name: string; description: string | null; parentId: string | null; defaultTeamId: string | null; defaultPriority: Priority | null; active: boolean }
export const BASE_TYPES = ["incident", "service_request", "question", "problem", "change"] as const;
export interface TicketType { id: string; name: string; description: string | null; baseType: (typeof BASE_TYPES)[number]; portal: boolean; active: boolean }
export interface TenantInfo { id: string; name: string; defaultLocale: string; timezone: string; currency: string; aiTriageMode: TriageMode; assistantName: string | null; assistantAvatar: string | null; voicePronunciations: { from: string; to: string }[]; aiPortalDailyRuns: number | null }
export const TRIAGE_MODES = ["auto_category", "suggest", "off"] as const;
export type TriageMode = (typeof TRIAGE_MODES)[number];

/** Tempo em cada status (minutos). business = só o horário de atendimento da política de SLA. */
export interface TicketStatusTime {
  hasCalendar: boolean;
  statuses: { status: Status; minutes: number; businessMinutes: number; entries: number; current: boolean; estimated: boolean }[];
  /** Trechos em ordem: com quem o chamado estava em cada um. */
  spans: { status: Status; enteredAt: string; leftAt: string | null; assigneeName: string | null; teamName: string | null; minutes: number; businessMinutes: number }[];
}
export interface StatusSum { tickets: number; minutes: number; businessMinutes: number; avgMinutes: number | null; avgBusinessMinutes: number | null }
export type RunningStatus = "new" | "open" | "pending_customer" | "pending_vendor" | "on_hold";
export interface StatusTimeGroup { id: string | null; name: string | null; tickets: number; statuses: Record<RunningStatus, StatusSum> }
export interface StatusTimeReport { tickets: number; statuses: (StatusSum & { status: RunningStatus })[]; byTeam: StatusTimeGroup[]; byAssignee: StatusTimeGroup[] }

export interface HistoryEvent {
  id: string; action: string; actorType: string; actorName: string | null; createdAt: string;
  metadata: Record<string, unknown> | null;
}
