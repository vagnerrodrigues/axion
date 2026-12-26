/** Tipos da API /v1/ai/center (Central da IA). */
export const PERIODS = [7, 30, 90] as const;
export type Period = (typeof PERIODS)[number];

/** Mesma ordem do catálogo da API (apps/api/src/ai/center/skills.ts). O teste da API confere os nomes. */
export const SKILL_KEYS = [
  "ticket_triage", "article_draft", "flow_proposal", "search_knowledge", "propose_ticket", "propose_ticket_update", "propose_note", "operations_overview", "search_tickets", "get_ticket", "ticket_stats",
  "search_clients", "get_client", "search_people", "list_team", "hours_stats", "list_problems", "list_changes", "hour_banks", "profitability", "sefaz_status",
] as const;
export type SkillKey = (typeof SKILL_KEYS)[number];
export const isSkill = (k: string): k is SkillKey => (SKILL_KEYS as readonly string[]).includes(k);

export const AREAS = ["tickets", "customers", "team", "itsm", "finance", "ops"] as const;

export interface Overview {
  status: { enabled: boolean; moduleEnabled: boolean; available: boolean; provider: "local" | "anthropic" | "mock" | "off"; model: string | null };
  demo: boolean; days: number;
  today: { used: number; limit: number | null };
  totals: { runs: number; succeeded: number; failed: number; refused: number; inputTokens: number; outputTokens: number; avgLatencyMs: number | null; people: number };
  decisions: { approved: number; rejected: number; pending: number };
  series: { day: string; runs: number; unsuccessful: number; inputTokens: number; outputTokens: number }[];
  quality: { day: string; helped: number; notHelped: number }[];
  modules: { kind: string; count: number }[];
  portal: { conversations: number; ticketed: number };
  neededDecision: number;
  topics: { name: string; count: number }[];
  engine: { checkedAt: string; lastSuccessAt: string | null; connectionErrors24h: number; tokens24h: number };
  errors: { error: string | null; count: number; lastAt: string }[];
  models: { model: string; count: number; tokens: number }[];
}
export interface SkillRow {
  key: string; area: (typeof AREAS)[number]; autonomy: "reads" | "proposes" | "acts"; since: string; source: "ticket" | "assistant";
  active: boolean; managersOnly: boolean; audiences: ("staff" | "portal")[]; uses: number; autoApplied: number; lastUsedAt: string | null; decisions: { approved: number; rejected: number } | null;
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

export interface Knowledge {
  semantic: boolean; staleDays: number; published: number; drafts: number; archived: number; public: number; indexed: number;
  indexErrors: number; stale: number; lastUpdatedAt: string | null;
}
export const CONNECTIONS = ["model", "database", "embeddings", "stt", "tts", "gemini", "sefaz", "email", "api", "webhooks"] as const;
export interface Connection {
  key: (typeof CONNECTIONS)[number]; status: "up" | "down" | "configured" | "off"; external: boolean; detail: string | null; lastAt: string | null; errors: number;
}
export interface Integrations { checkedAt: string; items: Connection[] }
export type InsightKey = "knowledgeGaps" | "failures" | "negativeFeedback" | "triageFailed" | "pendingDecisions" | "noKnowledge" | "indexErrors" | "staleKnowledge";
export interface Insight {
  key: InsightKey; impact: "high" | "medium" | "low"; area: "feedback" | "knowledge" | "activity"; count: number; detail: string | null;
  firstAt: string | null; lastAt: string | null;
}
export interface Change {
  id: number; action: string; actor: string | null; createdAt: string; subject: string | null;
  before: Record<string, unknown> | null; after: Record<string, unknown> | null; restorable: boolean;
}
export interface Governance {
  production: {
    provider: "local" | "anthropic" | "mock" | "off"; model: string | null; moduleEnabled: boolean;
    prompts: Record<"assistant" | "portal" | "triage" | "article" | "flow", string>;
    assistantName: string | null; triageMode: "off" | "suggest" | "auto_category"; dailyRuns: number | null; portalDailyRuns: number | null;
    rules: { active: number; total: number };
  };
  history: Change[];
}

export interface DocumentRow {
  id: string; title: string; source: "file" | "url"; fileName: string | null; url: string | null; sizeBytes: number;
  status: "queued" | "processing" | "ready" | "failed"; error: string | null; truncated: boolean; version: number; publishedVersion: number | null;
  collection: string | null; categoryId: string | null; categoryName: string | null; clientOrgId: string | null; clientName: string | null;
  visibility: "public" | "internal"; locale: "pt-BR" | "en" | "es"; validUntil: string | null; expired: boolean; duplicateOf: string | null;
  articleId: string | null; articleStatus: "draft" | "published" | "archived" | null; createdByName: string | null; updatedAt: string; chars: number;
}
export interface Documents { items: DocumentRow[]; maxBytes: number }
export interface DocumentDetail extends DocumentRow { content: string | null; versions: { version: number; fileName: string | null; createdAt: string; person: string | null; chars: number }[] }

export interface Example {
  id: string; name: string; context: string; question: string; expectedAnswer: string; procedure: string; avoidAnswer: string; notes: string;
  skill: string | null; categoryId: string | null; categoryName: string | null; audience: (typeof AUDIENCES)[number]; active: boolean; version: number; updatedAt: string;
}
export interface ExampleVersion { version: number; data: { expectedAnswer: string; question: string }; createdAt: string; person: string | null }

export const BEHAVIOR_MODULES = ["staff", "portal", "triage"] as const;
export const BEHAVIOR_FIELDS = {
  tone: ["friendly", "neutral", "direct"], formality: ["casual", "neutral", "formal"], detail: ["short", "balanced", "detailed"],
  language: ["simple", "technical"], emoji: ["never", "sometimes"],
} as const;
export type Behavior = { [K in keyof typeof BEHAVIOR_FIELDS]: (typeof BEHAVIOR_FIELDS)[K][number] | null } & { instructions: string };
export interface BehaviorSettings { scopes: { scope: string; settings: Behavior }[]; drafts: { key: string; version: number; data: Behavior }[] }
export interface Preview { module: string; text: string }
export interface SkillSetting { enabled: boolean; managersOnly: boolean; instructions: string }
export interface SkillSettings { items: (SkillSetting & { key: string; examples: number })[]; drafts: { key: string; version: number; data: SkillSetting }[] }
export interface ConfigVersion { version: number; data: Record<string, unknown>; published: boolean; createdAt: string; person: string | null }

export const VERDICTS = ["correct", "partial", "incorrect", "inappropriate", "review"] as const;
export interface ConfigRef { kind: "behavior" | "skill"; key: string; version: number }
export interface LabOptions { versions: (ConfigRef & { draft: boolean; createdAt: string })[]; documents: { id: string; title: string; version: number }[] }
export interface TestRun {
  id: string; audience: (typeof BEHAVIOR_MODULES)[number]; question: string; answer: string; status: "succeeded" | "failed" | "refused";
  setup: { drafts: ConfigRef[]; documents: string[]; documentTitles: string[] };
  trace: { calls: { name: string; ok: boolean }[]; proposals: unknown[]; applied: string[]; triage?: { priority: string; type: string; category: string | null } | null };
  model: string; latencyMs: number; tokens: number; verdict: (typeof VERDICTS)[number] | null; comment: string; publishedAt: string | null; createdAt: string; person: string | null;
}

export interface Recommendation extends Insight {
  id: string;
  decision: { status: "approved" | "rejected" | "postponed" | "task" | "forwarded"; by: string | null; at: string; until: string | null; ticket: { id: string; number: number } | null } | null;
}
type Tally = { helped: number; notHelped: number };
export interface Evaluations {
  summary: Tally & { pending: number }; weekly: (Tally & { week: string })[]; byModel: (Tally & { key: string | null })[]; bySkill: (Tally & { key: string })[];
  lab: Record<string, number>; options: { companies: { id: string; name: string }[]; users: { id: string; name: string }[]; models: string[] };
  items: (FeedbackItem & { company: string | null; model: string | null; skills: string[] })[];
}
export interface RunDetail {
  promptVersion: string; provider: string; proposals: string[]; output: Record<string, unknown> | null;
  events: { action: string; actorType: "user" | "agent" | "system"; actor: string | null; createdAt: string }[];
  feedback: { helped: boolean; correction: string | null } | null;
}
export interface Gaps {
  days: number; total: number; uncovered: number;
  groups: { category: string | null; count: number; tickets: { id: string; number: number; subject: string; solved: boolean }[] }[];
}
export interface Agent { id: string; name: string; instructions: string; keywords: string[]; modules: ("staff" | "portal" | "triage")[]; active: boolean }
export interface Agents { max: number; items: Agent[] }
