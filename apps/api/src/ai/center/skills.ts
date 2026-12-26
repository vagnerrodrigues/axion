/** O que a habilidade pode fazer: só ler, propor uma mudança que espera uma pessoa, ou também aplicar parte dela sozinha. */
export type SkillAutonomy = "reads" | "proposes" | "acts";
export type SkillArea = "tickets" | "customers" | "team" | "itsm" | "finance" | "ops";
export interface Skill { key: string; area: SkillArea; autonomy: SkillAutonomy; since: string; source: "ticket" | "assistant" }

const TRIAGE = "2026-12-19", ASSISTANT = "2026-12-21";

/** Triagem não é ferramenta do assistente: é uma execução própria (`ai_runs.kind`). */
export const TRIAGE_SKILL = "ticket_triage";
export const ARTICLE_SKILL = "article_draft";
export const FLOW_SKILL = "flow_proposal";

/**
 * Habilidades da IA mostradas na Central. As do assistente têm o mesmo nome da ferramenta em
 * `assistant/tools.ts`; ferramenta nova sem registro aqui (ou sem nome nas telas) quebra o teste.
 * `since` é a data em que a habilidade entrou no produto.
 */
export const SKILLS: readonly Skill[] = [
  { key: TRIAGE_SKILL, area: "tickets", autonomy: "proposes", since: TRIAGE, source: "ticket" },
  { key: ARTICLE_SKILL, area: "tickets", autonomy: "proposes", since: ASSISTANT, source: "ticket" },
  { key: FLOW_SKILL, area: "tickets", autonomy: "proposes", since: "2026-12-24", source: "ticket" },
  { key: "search_knowledge", area: "tickets", autonomy: "reads", since: ASSISTANT, source: "assistant" },
  { key: "propose_ticket", area: "tickets", autonomy: "proposes", since: ASSISTANT, source: "assistant" },
  { key: "propose_ticket_update", area: "tickets", autonomy: "proposes", since: ASSISTANT, source: "assistant" },
  { key: "propose_note", area: "tickets", autonomy: "proposes", since: "2026-12-25", source: "assistant" },
  { key: "operations_overview", area: "tickets", autonomy: "reads", since: ASSISTANT, source: "assistant" },
  { key: "search_tickets", area: "tickets", autonomy: "reads", since: ASSISTANT, source: "assistant" },
  { key: "get_ticket", area: "tickets", autonomy: "reads", since: ASSISTANT, source: "assistant" },
  { key: "ticket_stats", area: "tickets", autonomy: "reads", since: ASSISTANT, source: "assistant" },
  { key: "search_clients", area: "customers", autonomy: "reads", since: ASSISTANT, source: "assistant" },
  { key: "get_client", area: "customers", autonomy: "reads", since: ASSISTANT, source: "assistant" },
  { key: "search_people", area: "customers", autonomy: "reads", since: ASSISTANT, source: "assistant" },
  { key: "list_team", area: "team", autonomy: "reads", since: ASSISTANT, source: "assistant" },
  { key: "hours_stats", area: "team", autonomy: "reads", since: ASSISTANT, source: "assistant" },
  { key: "list_problems", area: "itsm", autonomy: "reads", since: ASSISTANT, source: "assistant" },
  { key: "list_changes", area: "itsm", autonomy: "reads", since: ASSISTANT, source: "assistant" },
  { key: "hour_banks", area: "finance", autonomy: "reads", since: ASSISTANT, source: "assistant" },
  { key: "profitability", area: "finance", autonomy: "reads", since: ASSISTANT, source: "assistant" },
  { key: "sefaz_status", area: "ops", autonomy: "reads", since: ASSISTANT, source: "assistant" },
];

export const SKILL_KEYS = SKILLS.map((s) => s.key) as [string, ...string[]];

/** Ação gravada em `ai_approvals` por cada habilidade que propõe. */
export const SKILL_ACTIONS: Record<string, string> = {
  [TRIAGE_SKILL]: "ticket.apply_triage",
  [FLOW_SKILL]: "flow.apply",
  propose_ticket: "assistant.create_ticket",
  propose_ticket_update: "assistant.update_ticket",
  propose_note: "assistant.add_note",
};
