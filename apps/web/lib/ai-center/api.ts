/** Tipos da API /v1/ai/center (Central da IA). */
export const PERIODS = [7, 30, 90] as const;
export type Period = (typeof PERIODS)[number];

/** Mesma ordem do catálogo da API (apps/api/src/ai/center/skills.ts). O teste da API confere os nomes. */
export const SKILL_KEYS = [
  "ticket_triage", "propose_ticket", "propose_ticket_update", "propose_note", "operations_overview", "search_tickets", "get_ticket", "ticket_stats",
  "search_clients", "get_client", "search_people", "list_team", "hours_stats", "list_problems", "list_changes", "hour_banks", "profitability", "sefaz_status",
] as const;
export type SkillKey = (typeof SKILL_KEYS)[number];
export const isSkill = (k: string): k is SkillKey => (SKILL_KEYS as readonly string[]).includes(k);

export const AREAS = ["tickets", "customers", "team", "itsm", "finance", "ops"] as const;

export interface Overview {
  status: { enabled: boolean; moduleEnabled: boolean; available: boolean; provider: "local" | "anthropic" | "mock" | "off"; model: string | null };
  demo: boolean; days: number;
  today: { used: number; limit: number };
  totals: { runs: number; succeeded: number; failed: number; refused: number; inputTokens: number; outputTokens: number; avgLatencyMs: number | null; people: number };
  decisions: { approved: number; rejected: number; pending: number };
  series: { day: string; runs: number; unsuccessful: number }[];
  errors: { error: string | null; count: number; lastAt: string }[];
  models: { model: string; count: number; tokens: number }[];
}
export interface SkillRow {
  key: string; area: (typeof AREAS)[number]; autonomy: "reads" | "proposes" | "acts"; since: string; source: "ticket" | "assistant";
  managersOnly: boolean; audiences: ("staff" | "portal")[]; uses: number; autoApplied: number; lastUsedAt: string | null; decisions: { approved: number; rejected: number } | null;
}
export interface Skills { demo: boolean; days: number; items: SkillRow[] }

export const RUN_FILTERS = ["pending", "succeeded", "failed", "refused"] as const;
export type RunFilter = (typeof RUN_FILTERS)[number];
export interface RunApproval { action: string; status: "pending" | "approved" | "rejected" | "expired"; decidedBy: string | null; decidedAt: string | null }
export interface Run {
  id: string; kind: string; status: "succeeded" | "failed" | "refused"; error: string | null; demo: boolean; model: string; promptVersion: string;
  inputTokens: number; outputTokens: number; latencyMs: number; createdAt: string; requestedBy: string | null;
  ticket: { id: string; number: number; subject: string } | null; tools: string[]; confidence: number | null; autoApplied: boolean; approvals: RunApproval[];
}
export interface Runs { items: Run[]; next: string | null }

export interface FeedbackItem {
  id: string; audience: "staff" | "portal"; helped: boolean; correction: string | null; question: string; answer: string;
  reviewedAt: string | null; createdAt: string; person: string | null;
}
export interface FeedbackList { summary: { helped: number; notHelped: number; pending: number }; items: FeedbackItem[] }
export const AUDIENCES = ["all", "staff", "portal"] as const;
export interface Guidance { id: string; title: string; content: string; audience: (typeof AUDIENCES)[number]; active: boolean }
export interface GuidanceList { items: Guidance[]; budget: number; used: { staff: number; portal: number } }
