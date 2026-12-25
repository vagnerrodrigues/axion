import { z } from "zod";
import { parseDuration } from "./duration.js";
import { evaluate } from "./expression.js";
import { checkForms, fieldKey, formOf, formSchema, sameShape, type FieldType, type FormField } from "./form.js";
import type { FlowIssue } from "./parse.js";
import type { FlowNode, ProcessModel } from "./model.js";

/**
 * O que um fluxo do AXION pode usar: gatilhos, ações, tarefa de pessoa e mensagens. Fonte única para a
 * API (valida ao publicar e executa) e para o editor (monta os formulários).
 */
const PRIORITY = z.enum(["critical", "high", "medium", "low"]);
const TYPE = z.enum(["incident", "service_request", "problem", "change", "question"]);
const STATUS = z.enum(["new", "open", "pending_customer", "pending_vendor", "on_hold", "resolved", "closed", "cancelled"]);
const SLA_KIND = z.enum(["resolution", "first_response"]);
const ids = z.array(z.uuid()).max(50);

/** Filtro comum aos gatilhos de chamado: lista vazia ou ausente = qualquer um. */
const filter = z.strictObject({
  priority: z.array(PRIORITY).optional(),
  type: z.array(TYPE).optional(),
  categoryId: ids.optional(),
  teamId: ids.optional(),
  clientOrgId: ids.optional(),
}).optional();
/** De qual formulário da biblioteca os campos vieram. Eles são copiados para o desenho: a versão publicada não muda sozinha. */
const libraryRef = z.strictObject({ formId: z.uuid(), version: z.number().int().positive() }).optional();
const condition = z.string().trim().max(1000).optional();
const base = { filter, condition };

export const TRIGGERS = {
  manual: z.strictObject({}),
  "ticket.created": z.strictObject(base),
  "ticket.status_changed": z.strictObject({ ...base, from: z.array(STATUS).optional(), to: z.array(STATUS).optional() }),
  "ticket.updated": z.strictObject({ ...base, fields: z.array(z.enum(["priority", "type", "assigneeId", "teamId", "categoryId"])).optional() }),
  "ticket.message_added": z.strictObject({ ...base, from: z.enum(["customer", "staff", "any"]).default("customer"), visibility: z.enum(["public", "internal", "any"]).default("public") }),
  "sla.warning": z.strictObject({ ...base, kind: SLA_KIND.default("resolution"), minutesBefore: z.number().int().min(5).max(10_080) }),
  "sla.breached": z.strictObject({ ...base, kind: z.enum(["resolution", "first_response", "any"]).default("any") }),
  /** Uma pessoa preencheu o formulário de início de um processo. `title` dá nome ao caso. */
  "form.submitted": z.strictObject({ form: formSchema.optional(), library: libraryRef, title: z.string().trim().max(200).optional() }),
  /** Outro sistema chamou o endereço do fluxo. O corpo fica em event.body; `ticketNumber` liga a um chamado existente. */
  "webhook.received": z.strictObject({ condition, ticketNumber: z.string().trim().max(200).optional() }),
} as const;
export type TriggerType = keyof typeof TRIGGERS;

/** Processo: começa por formulário e vive sem chamado. Automação: reage ao Desk ou a outro sistema. */
export const FLOW_KINDS = ["process", "automation"] as const;
export type FlowKind = (typeof FLOW_KINDS)[number];
export const kindOfTrigger = (t: TriggerType): FlowKind => (t === "form.submitted" ? "process" : "automation");

const text = (max: number) => z.string().trim().min(1).max(max);
/** Quem recebe o aviso. Pessoa específica vai como uuid. */
export const RECIPIENTS = ["starter", "assignee", "team", "coordinators", "managers"] as const;

export const ACTIONS = {
  /** Abre um chamado. Em fluxo que começou sem chamado, as etapas seguintes passam a trabalhar nele. */
  "ticket.create": z.strictObject({
    subject: text(300), description: z.string().trim().max(5000).optional(), type: TYPE.default("incident"), priority: PRIORITY.default("medium"),
    categoryId: z.uuid().optional(), teamId: z.uuid().optional(), clientOrgId: z.uuid().optional(),
  }),
  "ticket.update": z.strictObject({
    status: STATUS.optional(), priority: PRIORITY.optional(), type: TYPE.optional(),
    categoryId: z.uuid().optional(), teamId: z.uuid().optional(), addTags: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
  }).refine((v) => Object.values(v).some((x) => (Array.isArray(x) ? x.length : x !== undefined)), { message: "empty" }),
  "ticket.assign": z.discriminatedUnion("mode", [
    z.strictObject({ mode: z.literal("person"), assigneeId: z.uuid() }),
    /** Quem da equipe tem menos chamados em andamento. */
    z.strictObject({ mode: z.literal("least_busy"), teamId: z.uuid() }),
  ]),
  "ticket.comment": z.strictObject({ visibility: z.enum(["public", "internal"]).default("internal"), body: text(5000) }),
  notify: z.strictObject({ to: z.array(z.union([z.enum(RECIPIENTS), z.uuid()])).min(1).max(20), title: text(160), body: z.string().trim().max(1000).optional() }),
  /** A IA propõe e uma pessoa decide, sempre. `allow` limita o que ela pode propor. */
  "ai.propose": z.strictObject({ instruction: text(2000), allow: z.array(z.enum(["reply", "priority", "type", "category"])).min(1).max(4) }),
  webhook: z.strictObject({ endpointId: z.uuid() }),
  /** Grava os dados do caso num cadastro: cria o registro ou atualiza o que o caso já criou ou propôs mudar. */
  "record.save": z.strictObject({ formId: z.uuid() }),
} as const;
export type ActionType = keyof typeof ACTIONS;
export type ActionConfig<K extends ActionType> = z.output<(typeof ACTIONS)[K]>;

export const TASK_ROLES = ["admin", "manager", "coordinator", "technician"] as const;
/** Dono de uma etapa ou raia: papel, quem iniciou, uma equipe ("team:<uuid>") ou uma pessoa (uuid). */
const teamRef = z.string().regex(/^team:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
export const ownerSchema = z.union([z.enum(TASK_ROLES), z.literal("starter"), teamRef, z.uuid()]);
export const teamOf = (owner: string) => (owner.startsWith("team:") ? owner.slice(5) : null);
const laneSchema = z.strictObject({ assignee: ownerSchema.optional() });

export const taskSchema = z.strictObject({
  /** Dono, "ticket_assignee" (responsável pelo chamado) ou "lane" (o dono da raia onde a etapa está). */
  assignee: z.union([ownerSchema, z.literal("ticket_assignee"), z.literal("lane")]),
  instructions: z.string().trim().max(2000).optional(),
  /** Opções de decisão. A escolhida fica em steps.<nó>.outcome. Vazio = só concluir ("done"). */
  outcomes: z.array(z.strictObject({ key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), label: text(60),
    /** Recusar ou devolver não exige o formulário completo. */
    optionalForm: z.boolean().optional(),
    /** Reprovar ou devolver sem dizer por quê não ajuda ninguém. */
    commentRequired: z.boolean().optional() })).max(6).optional(),
  /** Campos que a pessoa preenche para concluir. */
  form: formSchema.optional(),
  library: libraryRef,
  /** Quem iniciou o caso não pode decidir esta etapa (separação de funções). */
  notStarter: z.boolean().optional(),
  /** Processo aberto para fora: quem pediu pode ler os campos e o comentário desta etapa. */
  shared: z.boolean().optional(),
  /** SLA da etapa, em ISO 8601 (PT4H). */
  dueIn: z.string().optional(),
  /** Conta o SLA da etapa só no horário de atendimento da política do chamado. */
  businessHours: z.boolean().default(true),
  /** Ao estourar: avisar quem é responsável e a gestão, ou também passar a tarefa para a gestão. */
  onOverdue: z.enum(["notify", "escalate"]).default("notify"),
});
export type TaskConfig = z.output<typeof taskSchema>;

export const callSchema = z.strictObject({
  /** Processo iniciado: vale a versão publicada no momento em que a etapa começa. */
  flowId: z.uuid(),
  /** Campo do formulário de início dele → campo deste processo que o preenche. */
  map: z.record(fieldKey, fieldKey).default({}),
  /** Campos dele que voltam para este processo, copiados do desenho dele como em `library`. */
  form: formSchema.optional(),
});
export type CallConfig = z.output<typeof callSchema>;

/** O valor de `from` serve em `to`? Texto aceita opção de lista; o formato é conferido com o valor na mão. */
export const fits = (from: FormField, to: FormField) => sameShape(from, to) || (["text", "textarea"].includes(to.type) && ["text", "textarea", "select"].includes(from.type));

/** O que este processo entrega e espera de volta combina com o processo iniciado? */
export function checkCall(fields: FormField[], node: FlowNode, child: { start: FormField[]; fields: FormField[] }): FlowIssue[] {
  const c = node.config as unknown as CallConfig;
  const issue = (code: string, f: FormField) => ({ code, nodeId: node.id, detail: f.label });
  return [
    ...child.start.flatMap((f) => {
      const from = fields.find((x) => x.key === c.map[f.key]);
      return !from ? (f.type !== "info" && (f.required || c.map[f.key]) ? [issue("call_field_required", f)] : []) : fits(from, f) ? [] : [issue("call_field_type", f)];
    }),
    ...(c.form ?? []).filter((f) => !child.fields.some((x) => x.key === f.key && sameShape(x, f))).map((f) => issue("call_return_missing", f)),
  ];
}

/** Quem responde pela etapa, já trocando "lane" pelo dono da raia. */
export function ownerOf(model: ProcessModel, node: FlowNode): string | undefined {
  const a = node.config?.assignee as string | undefined;
  return a === "lane" ? (model.lanes[node.lane ?? ""]?.config?.assignee as string | undefined) : a;
}

/** Campos que listam dados internos (equipe, empresas, cadastros): quem é de fora não pode escolher neles. */
export const INTERNAL_FIELDS: readonly FieldType[] = ["person", "client", "record"];

/** Etapas que quem pediu preenche: o início e as tarefas de "quem iniciou". */
export const requesterNodes = (model: ProcessModel) => Object.values(model.nodes).filter((n) => n.id === model.startId || (n.type === "userTask" && ownerOf(model, n) === "starter"));

/** Processo aberto para fora (portal ou link): nenhuma etapa do solicitante pode pedir dado interno. */
export function checkExternal(model: ProcessModel): FlowIssue[] {
  return requesterNodes(model).flatMap((n) => formOf(n).filter((f) => INTERNAL_FIELDS.includes(f.type)).map((f) => ({ code: "external_field", nodeId: n.id, detail: f.label })));
}

/** Campos de uma etapa que podem ser lidos por quem pediu: nenhum, se ela não foi marcada; nunca os de dado interno. */
export const sharedFields = (node: FlowNode | undefined) => (node?.config?.shared ? formOf(node).filter((f) => f.type !== "info" && !INTERNAL_FIELDS.includes(f.type)) : []);

/** Mensagens que um evento intermediário pode esperar, sempre do chamado da execução. */
export const MESSAGES = ["customer.replied", "ticket.resolved", "ticket.status_changed", "ticket.updated"] as const;
export type MessageName = (typeof MESSAGES)[number];

/** Mensagens que um evento do Desk entrega a quem está esperando. */
export function messagesFor(event: string, payload: Record<string, unknown>): MessageName[] {
  if (event === "ticket.message_added") return payload.from === "customer" ? ["customer.replied"] : [];
  if (event === "ticket.status_changed") return payload.to === "resolved" || payload.to === "closed" ? ["ticket.resolved", "ticket.status_changed"] : ["ticket.status_changed"];
  return event === "ticket.updated" ? ["ticket.updated"] : [];
}

const has = (list: unknown, v: unknown) => !Array.isArray(list) || list.length === 0 || list.includes(v);

/** O evento interessa a este gatilho? `vars` traz ticket e event. */
export function triggerMatches(type: string, config: Record<string, unknown>, vars: { ticket: Record<string, unknown>; event: Record<string, unknown> }): boolean {
  const { ticket, event } = vars;
  const f = (config.filter ?? {}) as Record<string, unknown>;
  for (const k of ["priority", "type", "teamId", "clientOrgId"]) if (!has(f[k], ticket[k])) return false;
  // Escolher a categoria vale para os serviços e itens abaixo dela.
  const categories = Array.isArray(ticket.categoryIds) ? ticket.categoryIds : [ticket.categoryId];
  if (!has(f.categoryId, ticket.categoryId) && !categories.some((id) => has(f.categoryId, id))) return false;
  if (type === "ticket.status_changed" && !(has(config.from, event.from) && has(config.to, event.to))) return false;
  if (type === "ticket.updated" && Array.isArray(config.fields) && config.fields.length
    && !config.fields.some((k) => Object.hasOwn((event.changes ?? {}) as object, k as string))) return false;
  if (type === "ticket.message_added") {
    // Mensagem do próprio sistema (fluxo, IA) nunca dispara.
    if (event.from === "system" || (config.from !== "any" && config.from !== event.from)) return false;
    if (config.visibility !== "any" && config.visibility !== event.visibility) return false;
  }
  if (type.startsWith("sla.") && config.kind !== "any" && config.kind !== event.kind) return false;
  return !config.condition || evaluate(String(config.condition), vars);
}

/** Confere gatilho e configuração de cada nó. Devolve o modelo com os padrões preenchidos ou a lista de problemas. */
export function checkFlow(model: ProcessModel, kind?: FlowKind): { issues: FlowIssue[]; trigger: { type: TriggerType; config: Record<string, unknown> } | null } {
  const issues: FlowIssue[] = [];
  const check = (n: FlowNode, schema: z.ZodType) => {
    const r = schema.safeParse(n.config ?? {});
    if (r.success) { n.config = r.data as Record<string, unknown>; return true; }
    for (const i of r.error.issues.slice(0, 5)) issues.push({ code: "invalid_config", nodeId: n.id, detail: i.path.join(".") || i.message });
    return false;
  };
  let trigger: { type: TriggerType; config: Record<string, unknown> } | null = null;
  for (const l of Object.values(model.lanes)) {
    const r = laneSchema.safeParse(l.config ?? {});
    if (!r.success) issues.push({ code: "invalid_config", nodeId: l.id, detail: "assignee" });
  }
  for (const n of Object.values(model.nodes)) {
    if (n.type === "startEvent") {
      if (!n.taskType) issues.push({ code: "trigger_required", nodeId: n.id });
      else if (!Object.hasOwn(TRIGGERS, n.taskType)) issues.push({ code: "unknown_trigger", nodeId: n.id, detail: n.taskType });
      else if (check(n, TRIGGERS[n.taskType as TriggerType])) {
        const cond = n.config!.condition as string | undefined;
        try { if (cond) evaluate(cond, {}); trigger = { type: n.taskType as TriggerType, config: n.config! }; }
        catch (e) { issues.push({ code: "invalid_condition", nodeId: n.id, detail: (e as Error).message }); }
      }
    } else if (n.type === "serviceTask") {
      if (!n.taskType || !Object.hasOwn(ACTIONS, n.taskType)) issues.push({ code: "action_required", nodeId: n.id, detail: n.taskType });
      else check(n, ACTIONS[n.taskType as ActionType]);
    } else if (n.type === "userTask") {
      const ok = check(n, taskSchema);
      if (ok && !ownerOf(model, n)) issues.push({ code: "lane_owner_required", nodeId: n.lane ?? n.id, detail: n.name });
      if (ok && n.config!.dueIn) {
        try { if (parseDuration(n.config!.dueIn as string) < 60_000) throw new Error(); } catch { issues.push({ code: "invalid_duration", nodeId: n.id, detail: String(n.config!.dueIn) }); }
      }
    } else if (n.type === "callActivity") {
      if (kind === "automation") issues.push({ code: "process_only", nodeId: n.id });
      check(n, callSchema);
    } else if (n.type === "messageEvent" && !(MESSAGES as readonly string[]).includes(n.messageName!)) {
      issues.push({ code: "unknown_message", nodeId: n.id, detail: n.messageName });
    }
  }
  if (trigger && kind && kindOfTrigger(trigger.type) !== kind) issues.push({ code: "wrong_trigger", nodeId: model.startId });
  issues.push(...checkForms(model));
  if (trigger?.type === "form.submitted" || (trigger?.type === "webhook.received" && !trigger.config.ticketNumber)) issues.push(...withoutTicket(model));
  return { issues, trigger };
}

/** Etapas que mexem no chamado e podem ser alcançadas antes de existir um. */
function withoutTicket(model: ProcessModel): FlowIssue[] {
  const issues: FlowIssue[] = [];
  const seen = new Set<string>();
  const queue = [model.startId];
  for (let id = queue.pop(); id; id = queue.pop()) {
    if (seen.has(id)) continue;
    seen.add(id);
    const n = model.nodes[id]!;
    if (n.taskType === "ticket.create") continue;
    if (n.type === "messageEvent" || ["ticket.update", "ticket.assign", "ticket.comment", "ai.propose"].includes(n.type === "serviceTask" ? n.taskType ?? "" : "")) issues.push({ code: "ticket_required", nodeId: id });
    queue.push(...n.outgoing.map((f) => model.flows[f]!.target));
  }
  return issues;
}

/** Referências a cadastros da organização, para a API conferir se existem antes de publicar. */
export function flowReferences(model: ProcessModel) {
  const out: { nodeId: string; kind: "team" | "category" | "client" | "member" | "endpoint" | "registry" | "process"; id: string }[] = [];
  const uuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v);
  const owner = (nodeId: string, v: unknown) => {
    if (typeof v !== "string") return;
    const team = teamOf(v);
    if (team) out.push({ nodeId, kind: "team", id: team }); else if (uuid(v)) out.push({ nodeId, kind: "member", id: v });
  };
  for (const l of Object.values(model.lanes)) owner(l.id, l.config?.assignee);
  for (const n of Object.values(model.nodes)) {
    const c = n.config ?? {};
    const f = (c.filter ?? {}) as Record<string, unknown>;
    const add = (kind: (typeof out)[number]["kind"], v: unknown) => { for (const x of Array.isArray(v) ? v : [v]) if (uuid(x)) out.push({ nodeId: n.id, kind, id: x }); };
    add("team", c.teamId); add("team", f.teamId); add("category", c.categoryId); add("category", f.categoryId); add("client", f.clientOrgId); add("client", c.clientOrgId);
    add("member", c.assigneeId); add("endpoint", c.endpointId);
    if (n.type === "userTask") owner(n.id, c.assignee);
    if (n.type === "callActivity") add("process", c.flowId);
    if (n.taskType === "notify") add("member", c.to);
    if (n.taskType === "record.save") add("registry", c.formId);
    for (const x of formOf(n)) if (x.type === "record") add("registry", x.formId);
  }
  return out;
}
