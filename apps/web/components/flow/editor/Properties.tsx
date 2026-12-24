"use client";

import type Modeler from "bpmn-js/lib/Modeler";
import { Plus, Trash2, TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { iconBtn, secondaryBtn } from "@/components/desk/ticket/parts";
import { PRIORITIES, STATUSES, type Category, type Client, type Person, type Team } from "@/lib/desk/api";
import type { FlowIssue, WebhookEndpoint } from "@/lib/flow";
import { ACTIONS, AI_FIELDS, EVENTS, outcomeKey, RECIPIENTS, TASK_ROLES, TICKET_FIELDS, TICKET_TYPES, TRIGGERS, type Config } from "@/lib/flow-editor";
import { IssueText, useResource } from "../common";
import { Check, Checks, ConditionField, Duration, FromWebhook, Select, Text, type Option, type Source } from "./fields";
import { configOf, setCondition, setConfig, setDefault, setDuration, setMessage, setProps, svc, type Bo, type El } from "./modeler";

interface Outcome { key: string; label: string }
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);
const str = (v: unknown) => (typeof v === "string" ? v : "");
const slug = (s: string) => s.replace(".", "_");

/** Cadastros usados nos formulários. Fica no editor, não no formulário, para não buscar de novo a cada item clicado. */
export function useDirectory() {
  const people = useResource<Person[]>("people").data ?? [];
  const teams = useResource<Team[]>("teams").data ?? [];
  const cats = useResource<Category[]>("categories").data ?? [];
  const clients = useResource<Client[]>("clients").data ?? [];
  const hooks = useResource<WebhookEndpoint[]>("webhook-endpoints").data ?? [];
  const opt = (x: { id: string; name: string }): Option => ({ value: x.id, label: x.name });
  return {
    people: people.filter((p) => p.role !== "requester").map((p) => ({ value: p.identityId, label: p.name })), teams: teams.map(opt),
    categories: cats.filter((c) => c.active).map(opt), clients: clients.map(opt), hooks: hooks.filter((h) => h.enabled).map(opt),
  };
}
export type Directory = ReturnType<typeof useDirectory>;

/** Formulário da etapa selecionada. Tudo grava direto no desenho e entra no desfazer. */
export function Properties({ modeler: m, el, dir, issues, onFocus }: { modeler: Modeler; el: El; dir: Directory; issues: FlowIssue[]; onFocus: (id: string) => void }) {
  const t = useTranslations("flow.editor");
  const bo = el.businessObject;
  const kind = kindOf(bo);
  const fromWebhook = svc(m, "elementRegistry").filter((e) => e.businessObject.$type === "bpmn:StartEvent" && e.businessObject.trigger === "webhook.received").length > 0;
  return (
    <FromWebhook value={fromWebhook}><div className="grid gap-4">
      <div><h2 className="font-semibold">{t(`kinds.${kind}`)}</h2><p className="mt-1 text-sm text-ax-muted">{t(`kindHints.${kind}`)}</p></div>
      {issues.length > 0 && <ul className="space-y-1 rounded-ax-sm border border-ax-warning/40 bg-ax-warning/10 px-3 py-2 text-sm">{issues.map((i, n) => <li key={n} className="flex gap-2"><TriangleAlert aria-hidden className="mt-0.5 size-4 flex-none text-ax-warning" /><span><IssueText i={i} /></span></li>)}</ul>}
      <Text label={t(kind === "flow" ? "pathName" : "name")} value={bo.name ?? ""} onCommit={(v) => setProps(m, el, { name: v || undefined })} />
      {kind === "start" && <StartForm m={m} el={el} dir={dir} />}
      {kind === "person" && <PersonForm m={m} el={el} dir={dir} />}
      {kind === "action" && <ActionForm m={m} el={el} dir={dir} />}
      {kind === "timer" && <Duration label={t("waitFor")} required value={bo.eventDefinitions?.[0]?.timeDuration?.body} onChange={(v) => v && setDuration(m, el, v)} />}
      {kind === "event" && <EventForm m={m} el={el} />}
      {kind === "xor" && <GatewayForm m={m} el={el} dir={dir} onFocus={onFocus} />}
      {kind === "flow" && bo.sourceRef?.$type === "bpmn:ExclusiveGateway" && <PathForm m={m} el={el} dir={dir} />}
    </div></FromWebhook>
  );
}

type Kind = "start" | "end" | "person" | "action" | "xor" | "and" | "timer" | "event" | "flow" | "other";
function kindOf(bo: Bo): Kind {
  switch (bo.$type) {
    case "bpmn:StartEvent": return "start";
    case "bpmn:EndEvent": return "end";
    case "bpmn:UserTask": return "person";
    case "bpmn:ServiceTask": return "action";
    case "bpmn:ExclusiveGateway": return "xor";
    case "bpmn:ParallelGateway": return "and";
    case "bpmn:SequenceFlow": return "flow";
    case "bpmn:IntermediateCatchEvent": { const d = bo.eventDefinitions?.[0]?.$type; return d === "bpmn:TimerEventDefinition" ? "timer" : d === "bpmn:MessageEventDefinition" ? "event" : "other"; }
    default: return "other";
  }
}

interface FormProps { m: Modeler; el: El; dir: Directory }

function useEnums() {
  const tp = useTranslations("desk.priority");
  const ts = useTranslations("desk.status");
  const tt = useTranslations("desk.ticket.types");
  return {
    priorities: PRIORITIES.map((p): Option => ({ value: p, label: tp(p) })), statuses: STATUSES.map((s): Option => ({ value: s, label: ts(s) })),
    types: TICKET_TYPES.map((x): Option => ({ value: x, label: tt(x) })),
  };
}

function StartForm({ m, el, dir }: FormProps) {
  const t = useTranslations("flow.editor");
  const tr = useTranslations("flow.triggers");
  const e = useEnums();
  const ticket = useTicketSources(dir);
  const trigger = el.businessObject.trigger ?? "";
  const c = configOf(el);
  const f = (c.filter ?? {}) as Config;
  const set = (p: Config) => setConfig(m, el, p);
  const filter = (k: string, label: string, options: Option[]) => <Checks label={label} options={options} value={list(f[k])} onChange={(v) => set({ filter: { ...((configOf(el).filter ?? {}) as Config), [k]: v } })} />;
  /** Trocar de gatilho mantém o filtro, que é comum, e larga o que era só do anterior. */
  const change = (v: string) => setProps(m, el, { trigger: v, config: JSON.stringify(v === "manual" || v === "webhook.received" || trigger === "webhook.received" ? {} : { ...(c.filter ? { filter: c.filter } : {}), ...(c.condition ? { condition: c.condition } : {}), ...(v === "sla.warning" ? { minutesBefore: 60 } : {}) }) });
  return (
    <>
      <Select label={t("start.when")} value={trigger} empty={trigger ? undefined : t("choose")} options={TRIGGERS.map((k) => ({ value: k, label: tr(slug(k) as "manual") }))} onChange={change} />
      {trigger === "ticket.status_changed" && <><Checks label={t("start.from")} hint={t("anyHint")} options={e.statuses} value={list(c.from)} onChange={(v) => set({ from: v })} /><Checks label={t("start.to")} options={e.statuses} value={list(c.to)} onChange={(v) => set({ to: v })} /></>}
      {trigger === "ticket.updated" && <Checks label={t("start.fields")} hint={t("anyHint")} options={TICKET_FIELDS.map((k) => ({ value: k, label: t(`ticketFields.${k}`) }))} value={list(c.fields)} onChange={(v) => set({ fields: v })} />}
      {trigger === "ticket.message_added" && <>
        <Select label={t("start.messageFrom")} value={str(c.from) || "customer"} options={(["customer", "staff", "any"] as const).map((k) => ({ value: k, label: t(`from.${k}`) }))} onChange={(v) => set({ from: v })} />
        <Select label={t("start.visibility")} value={str(c.visibility) || "public"} options={(["public", "internal", "any"] as const).map((k) => ({ value: k, label: t(`visibility.${k}`) }))} onChange={(v) => set({ visibility: v })} /></>}
      {trigger.startsWith("sla.") && <Select label={t("start.sla")} value={str(c.kind) || (trigger === "sla.breached" ? "any" : "resolution")}
        options={(trigger === "sla.breached" ? (["any", "resolution", "first_response"] as const) : (["resolution", "first_response"] as const)).map((k) => ({ value: k, label: t(`slaKind.${k}`) }))} onChange={(v) => set({ kind: v })} />}
      {trigger === "sla.warning" && <Text key={String(c.minutesBefore)} label={t("start.minutesBefore")} hint={t("start.minutesHint")} value={String(c.minutesBefore ?? "")} max={5} onCommit={(v) => set({ minutesBefore: /^\d+$/.test(v) ? Math.min(10_080, Math.max(5, Number(v))) : 60 })} />}
      {trigger === "webhook.received" && <>
        <p className="rounded-ax-sm bg-ax-bg px-3 py-2 text-xs text-ax-muted">{t("start.webhookHint")}</p>
        <Text label={t("start.ticketNumber")} hint={t("start.ticketNumberHint")} value={str(c.ticketNumber)} max={200} placeholder="{{event.body.ticket}}" onCommit={(v) => set({ ticketNumber: v })} />
        <div><p className="mb-1.5 text-sm font-medium">{t("start.onlyIf")}</p><ConditionField value={str(c.condition) || undefined} sources={c.ticketNumber ? ticket : []} onChange={(v) => set({ condition: v })} /></div></>}
      {trigger && trigger !== "manual" && trigger !== "webhook.received" && <>
        <details className="group rounded-ax-sm border border-ax-border p-3" open={Object.keys(f).length > 0}>
          <summary className="cursor-pointer text-sm font-medium">{t("start.filter")}</summary>
          <div className="mt-3 grid gap-4"><p className="text-xs text-ax-muted">{t("start.filterHint")}</p>
            {filter("priority", t("ticketFields.priority"), e.priorities)}{filter("type", t("ticketFields.type"), e.types)}{filter("categoryId", t("ticketFields.categoryId"), dir.categories)}
            {filter("teamId", t("ticketFields.teamId"), dir.teams)}{filter("clientOrgId", t("ticketFields.clientOrgId"), dir.clients)}</div>
        </details>
        <details className="rounded-ax-sm border border-ax-border p-3" open={!!c.condition}>
          <summary className="cursor-pointer text-sm font-medium">{t("start.condition")}</summary>
          <div className="mt-3"><ConditionField value={str(c.condition) || undefined} sources={ticket} onChange={(v) => set({ condition: v })} /></div>
        </details></>}
    </>
  );
}

function PersonForm({ m, el, dir }: FormProps) {
  const t = useTranslations("flow.editor");
  const tr = useTranslations("app.roles");
  const c = configOf(el);
  const set = (p: Config) => setConfig(m, el, p);
  const outcomes = (Array.isArray(c.outcomes) ? c.outcomes : []) as Outcome[];
  const setOutcomes = (v: Outcome[]) => set({ outcomes: v });
  return (
    <>
      <Select label={t("person.who")} value={str(c.assignee)} empty={c.assignee ? undefined : t("choose")} onChange={(v) => set({ assignee: v })}
        options={[{ value: "ticket_assignee", label: t("person.ticketAssignee") }, ...TASK_ROLES.map((r) => ({ value: r, label: t("person.anyRole", { role: tr(r) }) })), ...dir.people]} />
      <Text label={t("person.instructions")} value={str(c.instructions)} multiline max={2000} tokens onCommit={(v) => set({ instructions: v })} />
      <fieldset className="text-sm">
        <legend className="mb-1 font-medium">{t("person.outcomes")}</legend>
        <p className="mb-2 text-xs text-ax-muted">{t("person.outcomesHint")}</p>
        <ul className="space-y-1.5">{outcomes.map((o, i) => (
          <li key={o.key} className="flex items-end gap-1.5"><div className="flex-1"><Text label={t("person.option", { n: i + 1 })} value={o.label} max={60}
            onCommit={(v) => { const cur = (configOf(el).outcomes ?? []) as Outcome[]; setOutcomes(cur.map((x) => (x.key === o.key ? { ...x, label: v || x.label } : x))); }} /></div>
            <button type="button" className={iconBtn} aria-label={t("person.removeOption", { name: o.label })} title={t("person.removeOption", { name: o.label })} onClick={() => setOutcomes(outcomes.filter((x) => x.key !== o.key))}><Trash2 aria-hidden className="size-4" /></button></li>
        ))}</ul>
        {outcomes.length < 6 && <button type="button" className={`${secondaryBtn} mt-2 px-2.5 py-1.5 text-xs`} onClick={() => { const label = t("person.newOption", { n: outcomes.length + 1 }); setOutcomes([...outcomes, { key: outcomeKey(label, outcomes.map((o) => o.key)), label }]); }}><Plus aria-hidden className="size-3.5" />{t("person.addOption")}</button>}
      </fieldset>
      <Duration label={t("person.due")} hint={t("person.dueHint")} value={str(c.dueIn) || undefined} onChange={(v) => set({ dueIn: v })} />
      {!!c.dueIn && <>
        <Check label={t("person.businessHours")} checked={c.businessHours !== false} onChange={(v) => set({ businessHours: v })} />
        <Select label={t("person.onOverdue")} value={str(c.onOverdue) || "notify"} options={[{ value: "notify", label: t("person.overdueNotify") }, { value: "escalate", label: t("person.overdueEscalate") }]} onChange={(v) => set({ onOverdue: v })} /></>}
    </>
  );
}

/** Ao trocar de ação, a configuração começa do zero: os campos não têm nada em comum. */
const FRESH: Record<(typeof ACTIONS)[number], Config> = {
  "ticket.create": { type: "incident", priority: "medium" }, "ticket.update": {}, "ticket.assign": { mode: "least_busy" }, "ticket.comment": { visibility: "internal" }, notify: { to: ["assignee"], title: "#{{ticket.number}} {{ticket.subject}}" }, "ai.propose": { allow: ["reply"] }, webhook: {},
};

function ActionForm({ m, el, dir }: FormProps) {
  const t = useTranslations("flow.editor");
  const e = useEnums();
  const action = el.businessObject.taskType ?? "";
  const c = configOf(el);
  const set = (p: Config) => setConfig(m, el, p);
  const none = t("keep");
  const to = list(c.to);
  return (
    <>
      <Select label={t("action.what")} value={action} empty={action ? undefined : t("choose")} options={ACTIONS.map((k) => ({ value: k, label: t(`actions.${slug(k) as "notify"}`) }))}
        onChange={(v) => setProps(m, el, { taskType: v, config: JSON.stringify(FRESH[v as "notify"]) })} />
      {action === "ticket.create" && <>
        <Text label={t("action.subject")} value={str(c.subject)} max={300} tokens onCommit={(v) => set({ subject: v })} />
        <Text label={t("action.description")} value={str(c.description)} multiline max={5000} tokens onCommit={(v) => set({ description: v })} />
        <Select label={t("ticketFields.type")} options={e.types} value={str(c.type) || "incident"} onChange={(v) => set({ type: v })} />
        <Select label={t("ticketFields.priority")} options={e.priorities} value={str(c.priority) || "medium"} onChange={(v) => set({ priority: v })} />
        <Select label={t("ticketFields.clientOrgId")} empty={t("none")} options={dir.clients} value={str(c.clientOrgId)} onChange={(v) => set({ clientOrgId: v })} />
        <Select label={t("ticketFields.categoryId")} empty={t("none")} options={dir.categories} value={str(c.categoryId)} onChange={(v) => set({ categoryId: v })} />
        <Select label={t("ticketFields.teamId")} empty={t("none")} options={dir.teams} value={str(c.teamId)} onChange={(v) => set({ teamId: v })} />
        <p className="text-xs text-ax-muted">{t("action.createHint")}</p></>}
      {action === "ticket.update" && <>
        <Select label={t("ticketFields.status")} empty={none} options={e.statuses} value={str(c.status)} onChange={(v) => set({ status: v })} />
        <Select label={t("ticketFields.priority")} empty={none} options={e.priorities} value={str(c.priority)} onChange={(v) => set({ priority: v })} />
        <Select label={t("ticketFields.type")} empty={none} options={e.types} value={str(c.type)} onChange={(v) => set({ type: v })} />
        <Select label={t("ticketFields.categoryId")} empty={none} options={dir.categories} value={str(c.categoryId)} onChange={(v) => set({ categoryId: v })} />
        <Select label={t("ticketFields.teamId")} empty={none} options={dir.teams} value={str(c.teamId)} onChange={(v) => set({ teamId: v })} />
        <Text label={t("action.tags")} hint={t("action.tagsHint")} max={400} value={list(c.addTags).join(", ")} onCommit={(v) => set({ addTags: [...new Set(v.split(",").map((x) => x.trim().slice(0, 40)).filter(Boolean))].slice(0, 10) })} /></>}
      {action === "ticket.assign" && <>
        <Select label={t("action.assignHow")} value={str(c.mode)} options={[{ value: "least_busy", label: t("action.leastBusy") }, { value: "person", label: t("action.person") }]} onChange={(v) => setConfig(m, el, { mode: v }, true)} />
        {c.mode === "person" ? <Select label={t("action.who")} empty={c.assigneeId ? undefined : t("choose")} options={dir.people} value={str(c.assigneeId)} onChange={(v) => set({ assigneeId: v })} />
          : <Select label={t("ticketFields.teamId")} hint={dir.teams.length ? undefined : t("action.noTeams")} empty={c.teamId ? undefined : t("choose")} options={dir.teams} value={str(c.teamId)} onChange={(v) => set({ teamId: v })} />}</>}
      {action === "ticket.comment" && <>
        <Select label={t("action.commentTo")} value={str(c.visibility) || "internal"} options={[{ value: "internal", label: t("visibility.internal") }, { value: "public", label: t("visibility.public") }]} onChange={(v) => set({ visibility: v })} />
        <Text label={t("action.body")} value={str(c.body)} multiline max={5000} tokens onCommit={(v) => set({ body: v })} /></>}
      {action === "notify" && <>
        <Checks label={t("action.to")} value={to} onChange={(v) => set({ to: v })} options={[...RECIPIENTS.map((r) => ({ value: r, label: t(`recipients.${r}`) })), ...dir.people]} />
        <Text label={t("action.title")} value={str(c.title)} tokens onCommit={(v) => set({ title: v })} />
        <Text label={t("action.bodyOptional")} value={str(c.body)} multiline max={1000} tokens onCommit={(v) => set({ body: v })} /></>}
      {action === "ai.propose" && <>
        <Text label={t("action.instruction")} hint={t("action.instructionHint")} value={str(c.instruction)} multiline max={2000} onCommit={(v) => set({ instruction: v })} />
        <Checks label={t("action.allow")} value={list(c.allow)} options={AI_FIELDS.map((k) => ({ value: k, label: t(`aiFields.${k}`) }))} onChange={(v) => set({ allow: v })} />
        <p className="rounded-ax-sm bg-ax-bg px-3 py-2 text-xs text-ax-muted">{t("action.aiApproval")}</p></>}
      {action === "webhook" && <Select label={t("action.endpoint")} hint={t(dir.hooks.length ? "action.endpointHint" : "action.noEndpoints")} empty={c.endpointId ? undefined : t("choose")} options={dir.hooks} value={str(c.endpointId)} onChange={(v) => set({ endpointId: v })} />}
    </>
  );
}

function EventForm({ m, el }: { m: Modeler; el: El }) {
  const t = useTranslations("flow.editor");
  const name = el.businessObject.eventDefinitions?.[0]?.messageRef?.name ?? "";
  return (
    <>
      <Select label={t("event.what")} value={name} empty={name ? undefined : t("choose")} options={EVENTS.map((k) => ({ value: k, label: t(`events.${slug(k) as "customer_replied"}`) }))} onChange={(v) => setMessage(m, el, v)} />
      <Duration label={t("event.timeout")} hint={t("event.timeoutHint")} value={el.businessObject.timeout} onChange={(v) => setProps(m, el, { timeout: v })} />
    </>
  );
}

// ---------- Decisão ----------
function useTicketSources(dir: Directory): Source[] {
  const t = useTranslations("flow.editor");
  const e = useEnums();
  const yesNo = [{ value: true, label: t("yes") }, { value: false, label: t("no") }];
  const out: Source[] = [
    { path: "ticket.priority", label: t("ticketFields.priority"), values: e.priorities }, { path: "ticket.status", label: t("ticketFields.status"), values: e.statuses }, { path: "ticket.type", label: t("ticketFields.type"), values: e.types },
    { path: "ticket.contactVip", label: t("ticketFields.vip"), values: yesNo }, { path: "ticket.resolutionBreached", label: t("ticketFields.breached"), values: yesNo },
    { path: "ticket.assigneeId", label: t("ticketFields.assigneeId"), values: [{ value: null, label: t("nobody") }, ...dir.people] },
    { path: "ticket.categoryId", label: t("ticketFields.categoryId"), values: [{ value: null, label: t("none") }, ...dir.categories] },
    { path: "ticket.teamId", label: t("ticketFields.teamId"), values: [{ value: null, label: t("none") }, ...dir.teams] },
    { path: "ticket.clientOrgId", label: t("ticketFields.clientOrgId"), values: [{ value: null, label: t("none") }, ...dir.clients] },
  ];
  return out;
}

/** Resultado das etapas que vêm antes desta decisão, as mais próximas primeiro; depois, os dados do chamado. */
function useSources(m: Modeler, gateway: Bo, dir: Directory): Source[] {
  const t = useTranslations("flow.editor");
  const ticket = useTicketSources(dir);
  const seen = new Set<string>([gateway.id]);
  const before: Bo[] = [];
  for (let layer = [gateway]; layer.length;) {
    const next = layer.flatMap((n) => (n.incoming ?? []).map((f) => f.sourceRef!)).filter((n) => n && !seen.has(n.id) && !!seen.add(n.id));
    before.push(...next); layer = next;
  }
  const steps = before.flatMap((n): Source[] => {
    const el = svc(m, "elementRegistry").get(n.id);
    if (!el) return [];
    const name = n.name || t("unnamed");
    const c = configOf(el);
    if (n.$type === "bpmn:UserTask") {
      const o = (Array.isArray(c.outcomes) ? c.outcomes : []) as Outcome[];
      return o.length ? [{ path: `steps.${n.id}.outcome`, label: t("condition.answer", { name }), values: o.map((x) => ({ value: x.key, label: x.label })) }] : [];
    }
    if (n.taskType === "ai.propose") return [{ path: `steps.${n.id}.decision`, label: t("condition.aiDecision", { name }), values: (["approved", "rejected", "no_change", "expired"] as const).map((k) => ({ value: k, label: t(`aiDecisions.${k}`) })) }];
    if (n.eventDefinitions?.[0]?.$type === "bpmn:MessageEventDefinition") return [{ path: `steps.${n.id}.timedOut`, label: t("condition.wait", { name }), values: [{ value: true, label: t("condition.timedOut") }, { value: false, label: t("condition.arrived") }] }];
    return [];
  });
  return [...steps, ...ticket];
}

function GatewayForm({ m, el, dir, onFocus }: FormProps & { onFocus: (id: string) => void }) {
  const t = useTranslations("flow.editor");
  const sources = useSources(m, el.businessObject, dir);
  const flows = el.businessObject.outgoing ?? [];
  if (flows.length < 2) return <p className="rounded-ax-sm bg-ax-bg px-3 py-2 text-sm text-ax-muted">{t("gateway.needTwo")}</p>;
  return (
    <div className="grid gap-3">
      <p className="text-xs text-ax-muted">{t("gateway.hint")}</p>
      {flows.map((f) => {
        const flow = svc(m, "elementRegistry").get(f.id);
        if (!flow) return null;
        const isDefault = el.businessObject.default?.id === f.id;
        return (
          <section key={f.id} className="grid gap-2.5 rounded-ax border border-ax-border p-3 text-sm">
            <button type="button" className="text-left font-medium hover:text-ax-accent" onClick={() => onFocus(f.id)}>{t("gateway.path", { name: f.name || "—", target: f.targetRef?.name || t("unnamed") })}</button>
            <label className="flex items-center gap-2"><input type="radio" className="accent-ax-accent" name={`def-${el.id}`} checked={isDefault} onChange={() => setDefault(m, el, flow)} />{t("gateway.default")}</label>
            {!isDefault && <ConditionField value={f.conditionExpression?.body} sources={sources} onChange={(v) => setCondition(m, flow, v)} />}
          </section>
        );
      })}
    </div>
  );
}

function PathForm({ m, el, dir }: FormProps) {
  const t = useTranslations("flow.editor");
  const source = el.businessObject.sourceRef!;
  const sources = useSources(m, source, dir);
  const gateway = svc(m, "elementRegistry").get(source.id);
  const isDefault = source.default?.id === el.id;
  return (
    <>
      <Check label={t("gateway.default")} checked={isDefault} onChange={(v) => { if (!gateway) return; if (v) setDefault(m, gateway, el); else setProps(m, gateway, { default: undefined }); }} />
      {!isDefault && <div><p className="mb-1.5 text-sm font-medium">{t("gateway.when")}</p><ConditionField value={el.businessObject.conditionExpression?.body} sources={sources} onChange={(v) => setCondition(m, el, v)} /></div>}
    </>
  );
}
