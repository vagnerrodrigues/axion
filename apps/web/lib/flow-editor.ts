/**
 * Partes puras do editor de fluxos: itens da barra lateral, durações e condições. O que o motor aceita está em
 * packages/flow (catálogo); o teste deste arquivo confere que as duas pontas continuam iguais.
 */
export const TRIGGERS = ["manual", "ticket.created", "ticket.status_changed", "ticket.updated", "ticket.message_added", "sla.warning", "sla.breached", "webhook.received"] as const;
export const ACTIONS = ["ticket.create", "ticket.update", "ticket.assign", "ticket.comment", "notify", "ai.propose", "webhook"] as const;
export const RECIPIENTS = ["assignee", "team", "coordinators", "managers"] as const;
export const TASK_ROLES = ["admin", "manager", "coordinator", "technician"] as const;
export const EVENTS = ["customer.replied", "ticket.resolved", "ticket.status_changed", "ticket.updated"] as const;
export const TICKET_TYPES = ["incident", "service_request", "problem", "change", "question"] as const;
export const TICKET_FIELDS = ["priority", "type", "assigneeId", "teamId", "categoryId"] as const;
export const AI_FIELDS = ["reply", "priority", "type", "category"] as const;
/** Dados do chamado que podem entrar em textos. */
export const TOKENS = ["number", "subject", "clientName", "contactName", "assigneeName", "teamName", "categoryName", "priority", "status"] as const;

/** Dado que chegou no webhook de entrada: event.body.<campo>. */
export const RECEIVED = "event.body.";

export type Config = Record<string, unknown>;
export const ITEM_KEYS = ["start", "end", "task", "approval", "create", "update", "assign", "comment", "notify", "ai", "webhook", "xor", "and", "timer", "event"] as const;
export type ItemKey = (typeof ITEM_KEYS)[number];
export interface Item { type: string; def?: string; taskType?: (typeof ACTIONS)[number]; trigger?: (typeof TRIGGERS)[number]; config?: Config; duration?: string; message?: (typeof EVENTS)[number] }

/** Cada item já nasce com a configuração mais comum, para o fluxo ficar perto de publicável ao soltar. */
export const ITEMS: Record<ItemKey, Item> = {
  start: { type: "bpmn:StartEvent", trigger: "ticket.created" },
  end: { type: "bpmn:EndEvent" },
  task: { type: "bpmn:UserTask", config: { assignee: "ticket_assignee" } },
  approval: { type: "bpmn:UserTask", config: { assignee: "manager" } }, // as opções entram no idioma de quem desenha
  create: { type: "bpmn:ServiceTask", taskType: "ticket.create", config: { type: "incident", priority: "medium" } },
  update: { type: "bpmn:ServiceTask", taskType: "ticket.update", config: { priority: "high" } },
  assign: { type: "bpmn:ServiceTask", taskType: "ticket.assign", config: { mode: "least_busy" } },
  comment: { type: "bpmn:ServiceTask", taskType: "ticket.comment", config: { visibility: "internal" } },
  notify: { type: "bpmn:ServiceTask", taskType: "notify", config: { to: ["assignee"], title: "#{{ticket.number}} {{ticket.subject}}" } },
  ai: { type: "bpmn:ServiceTask", taskType: "ai.propose", config: { allow: ["reply"] } },
  webhook: { type: "bpmn:ServiceTask", taskType: "webhook", config: {} },
  xor: { type: "bpmn:ExclusiveGateway" },
  and: { type: "bpmn:ParallelGateway" },
  timer: { type: "bpmn:IntermediateCatchEvent", def: "bpmn:TimerEventDefinition", duration: "PT1H" },
  event: { type: "bpmn:IntermediateCatchEvent", def: "bpmn:MessageEventDefinition", message: "customer.replied" },
};
export const PALETTE: { key: "events" | "people" | "actions" | "paths" | "waits"; items: ItemKey[] }[] = [
  { key: "events", items: ["start", "end"] },
  { key: "people", items: ["task", "approval"] },
  { key: "paths", items: ["xor", "and"] },
  { key: "waits", items: ["timer", "event"] },
  { key: "actions", items: ["notify", "create", "update", "assign", "comment", "ai", "webhook"] },
];

/** Tira o que está vazio: o esquema do motor distingue "ausente" de "em branco". */
export function clean(c: Config): Config {
  return Object.fromEntries(Object.entries(c).flatMap(([k, v]) => {
    const x = v && typeof v === "object" && !Array.isArray(v) ? clean(v as Config) : v;
    const empty = x === undefined || x === null || x === "" || (Array.isArray(x) && !x.length) || (typeof x === "object" && !Array.isArray(x) && !Object.keys(x as object).length);
    return empty ? [] : [[k, x]];
  }));
}
export function readConfig(raw: unknown): Config {
  try { const c: unknown = JSON.parse(String(raw || "{}")); return c && typeof c === "object" && !Array.isArray(c) ? (c as Config) : {}; } catch { return {}; }
}

// ---------- Duração (ISO 8601) em número e unidade ----------
export type Unit = "M" | "H" | "D";
const MIN: Record<Unit, number> = { M: 1, H: 60, D: 1440 };
export const toIso = (n: number, unit: Unit) => (unit === "D" ? `P${n}D` : `PT${n}${unit}`);
export function fromIso(iso: string | undefined): { n: number; unit: Unit } | null {
  const m = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(iso?.trim() ?? "");
  if (!m) return null;
  const [w, d, h, min, s] = m.slice(1).map((x) => Number(x ?? 0)) as [number, number, number, number, number];
  const total = (w * 7 + d) * 1440 + h * 60 + min + Math.ceil(s / 60);
  if (!total) return null;
  const unit = (["D", "H", "M"] as const).find((u) => total % MIN[u] === 0)!;
  // Mantém a unidade em que foi escrito: "PT24H" segue em horas.
  const own: Unit | null = min || s ? "M" : h ? "H" : null;
  const u = own && total % MIN[own] === 0 ? own : unit;
  return { n: total / MIN[u], unit: u };
}

// ---------- Condição: "campo é valor", ligadas por E ou OU ----------
export interface Clause { path: string; op: "==" | "!="; value: string | number | boolean | null }
export interface Condition { join: "&&" | "||"; clauses: Clause[] }
const PATH = /^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$/;

const literal = (v: Clause["value"]) => (typeof v === "string" ? `"${v.replace(/"/g, "")}"` : String(v));
export const formatCondition = (c: Condition) => (c.clauses.length ? `\${${c.clauses.map((x) => `${x.path} ${x.op} ${literal(x.value)}`).join(` ${c.join} `)}}` : undefined);

/** Texto digitado vira o tipo que viria no JSON: 5 é número, true é lógico, o resto é texto. */
export function typedValue(raw: string): Clause["value"] {
  const v = raw.trim();
  if (v === "true" || v === "false") return v === "true";
  return /^-?\d{1,15}(\.\d+)?$/.test(v) && String(Number(v)) === v ? Number(v) : v;
}

/** null = expressão que os campos simples não representam; a tela mostra o texto. */
export function parseCondition(src: string | undefined): Condition | null {
  const body = (src ?? "").trim().replace(/^\$\{/, "").replace(/\}$/, "").trim();
  if (!body) return { join: "&&", clauses: [] };
  // Separa por && e || fora de aspas.
  const parts: string[] = [];
  const joins = new Set<string>();
  let cur = "", quote = "";
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!, two = body.slice(i, i + 2);
    if (quote) { if (ch === quote) quote = ""; cur += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (two === "&&" || two === "||") { joins.add(two); parts.push(cur); cur = ""; i++; continue; }
    cur += ch;
  }
  parts.push(cur);
  if (joins.size > 1 || quote) return null;
  const clauses: Clause[] = [];
  for (const p of parts) {
    const m = /^\s*([\w.]+)\s*(==|!=)\s*("[^"]*"|'[^']*'|true|false|null|-?\d+(?:\.\d+)?)\s*$/.exec(p);
    if (!m || !PATH.test(m[1]!)) return null;
    const v = m[3]!;
    clauses.push({ path: m[1]!, op: m[2] as "==", value: v === "true" ? true : v === "false" ? false : v === "null" ? null : /^[-\d]/.test(v) ? Number(v) : v.slice(1, -1) });
  }
  return { join: joins.has("||") ? "||" : "&&", clauses };
}

/** Chave estável a partir do rótulo ("Solução confere" vira "solucao_confere"), sem repetir as que já existem. */
export function outcomeKey(label: string, taken: string[]): string {
  const base = label.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^[^a-z]+|_+$/g, "").slice(0, 36) || "opcao";
  let key = base;
  for (let n = 2; taken.includes(key); n++) key = `${base}_${n}`;
  return key;
}
