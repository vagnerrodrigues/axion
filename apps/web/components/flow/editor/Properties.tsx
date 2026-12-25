"use client";

import type Modeler from "bpmn-js/lib/Modeler";
import { ClipboardList, ExternalLink, GitBranch, Plus, Trash2, TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { createContext, use, useEffect, useState } from "react";
import { iconBtn, secondaryBtn } from "@/components/desk/ticket/parts";
import { Link } from "@/i18n/navigation";
import { api, PRIORITIES, STATUSES, type Category, type Client, type Person, type Team } from "@/lib/desk/api";
import { flatOptions, inUse } from "@/lib/desk/classification";
import type { Contract, Flow, FlowIssue, FlowKind, FlowRow, WebhookEndpoint } from "@/lib/flow";
import type { FormInfo, FormRow } from "@/lib/forms";
import { ACTIONS, AI_FIELDS, EVENTS, fits, formOf, isRef, itemOf, outcomeKey, type FormField, type ItemKey, RECIPIENTS, TASK_ROLES, TICKET_FIELDS, TICKET_TYPES, TRIGGERS, type Config } from "@/lib/flow-editor";
import { IssueText, useResource } from "../common";
import { FormDesigner, type StepForm } from "../form/FormDesigner";
import { CaseTokens, Check, Checks, ConditionField, Duration, FromWebhook, Select, Text, type Option, type Source } from "./fields";
import { configOf, createPaths, laneOf, needsPaths, setCondition, setConfig, setDefault, setDuration, setMessage, setProps, svc, type Bo, type El, type Labels } from "./modeler";

interface Outcome { key: string; label: string; optionalForm?: boolean; commentRequired?: boolean }
const IsProcess = createContext(false);
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);
const str = (v: unknown) => (typeof v === "string" ? v : "");
const slug = (s: string) => s.replace(".", "_");

/** Cadastros usados nos formulários. Fica no editor, não no formulário, para não buscar de novo a cada item clicado. */
export function useDirectory(flow: Flow) {
  const people = useResource<Person[]>("people").data ?? [];
  const teams = useResource<Team[]>("teams").data ?? [];
  const cats = useResource<Category[]>("categories").data ?? [];
  const clients = useResource<Client[]>("clients").data ?? [];
  const hooks = useResource<WebhookEndpoint[]>("webhook-endpoints").data ?? [];
  const forms = (useResource<FormRow[]>("forms").data ?? []).filter((f) => f.status === "active");
  const flows = useResource<FlowRow[]>("flows?kind=process").data ?? [];
  const opt = (x: { id: string; name: string }): Option => ({ value: x.id, label: x.name });
  return {
    people: people.filter((p) => p.role !== "requester").map((p) => ({ value: p.identityId, label: p.name })), teams: teams.map(opt),
    categories: flatOptions(inUse(cats)).map(opt), rootCategories: inUse(cats).filter((c) => !c.parentId).map(opt), clients: clients.map(opt), hooks: hooks.filter((h) => h.enabled).map(opt), forms,
    // Quem tem formulário com aprovação começa pelo formulário, não por outro processo.
    processes: flows.filter((f) => f.status === "active" && !f.formId && f.id !== flow.id).map(opt),
  };
}
export type Directory = ReturnType<typeof useDirectory>;

/** Formulário da etapa selecionada. Tudo grava direto no desenho e entra no desfazer. */
export function Properties({ modeler: m, el, kind: flowKind, dir, labels, issues, onFocus }: { labels: Labels; modeler: Modeler; kind: FlowKind; el: El; dir: Directory; issues: FlowIssue[]; onFocus: (id: string) => void }) {
  const t = useTranslations("flow.editor");
  const bo = el.businessObject;
  const kind = kindOf(bo);
  const fromWebhook = svc(m, "elementRegistry").filter((e) => e.businessObject.$type === "bpmn:StartEvent" && e.businessObject.trigger === "webhook.received").length > 0;
  const process = flowKind === "process";
  // Dados do caso para inserir em textos, com o caminho que o motor lê.
  const tokens = process ? [{ path: "case.title", label: t("caseTokens.title") }, { path: "case.number", label: t("caseTokens.number") }, { path: "starter.name", label: t("caseTokens.starter") }, { path: "starter.company", label: t("caseTokens.company") },
    ...allFields(m).filter((f) => f.type !== "table").map((f) => ({ path: `data.${f.key}${isRef(f) ? ".name" : ""}`, label: f.label }))] : null;
  return (
    <IsProcess value={process}><CaseTokens value={tokens}><FromWebhook value={fromWebhook}><div className="grid gap-4">
      <div><h2 className="font-semibold">{t(`kinds.${kind}`)}</h2><p className="mt-1 text-sm text-ax-muted">{t(`kindHints.${process && kind === "start" ? "processStart" : kind}`)}</p></div>
      {issues.length > 0 && <ul className="space-y-1 rounded-ax-sm border border-ax-warning/40 bg-ax-warning/10 px-3 py-2 text-sm">{issues.map((i, n) => <li key={n} className="flex gap-2"><TriangleAlert aria-hidden className="mt-0.5 size-4 flex-none text-ax-warning" /><span><IssueText i={i} /></span></li>)}</ul>}
      <Text label={t(kind === "flow" ? "pathName" : "name")} value={bo.name ?? ""} onCommit={(v) => setProps(m, el, { name: v || undefined })} />
      {kind === "start" && <StartForm m={m} el={el} dir={dir} />}
      {kind === "person" && <PersonForm m={m} el={el} dir={dir} labels={labels} />}
      {kind === "call" && <CallForm m={m} el={el} dir={dir} />}
      {kind === "lane" && <LaneForm m={m} el={el} dir={dir} />}
      {kind === "action" && <ActionForm m={m} el={el} dir={dir} />}
      {kind === "timer" && <Duration label={t("waitFor")} required value={bo.eventDefinitions?.[0]?.timeDuration?.body} onChange={(v) => v && setDuration(m, el, v)} />}
      {kind === "event" && <EventForm m={m} el={el} />}
      {kind === "xor" && <GatewayForm m={m} el={el} dir={dir} onFocus={onFocus} />}
      {kind === "flow" && bo.sourceRef?.$type === "bpmn:ExclusiveGateway" && <PathForm m={m} el={el} dir={dir} />}
    </div></FromWebhook></CaseTokens></IsProcess>
  );
}

/** Formulários de todas as etapas, na ordem em que foram desenhadas. */
function stepForms(m: Modeler, unnamed: string): StepForm[] {
  return svc(m, "elementRegistry").filter((e) => !e.labelTarget && ["bpmn:StartEvent", "bpmn:UserTask", "bpmn:CallActivity"].includes(e.businessObject.$type))
    .map((e) => ({ id: e.id, name: e.businessObject.name || unnamed, fields: formOf(configOf(e)) }));
}
/** Campos do processo, uma vez cada: a mesma chave em duas etapas é o mesmo dado. */
function allFields(m: Modeler): FormField[] {
  return [...new Map(stepForms(m, "").flatMap((s) => s.fields).filter((f) => f.type !== "info").map((f) => [f.key, f])).values()];
}

/** Resumo do formulário da etapa e o botão que abre o editor. */
function StepFormField({ m, el, dir }: FormProps) {
  const t = useTranslations("flow.designer");
  const te = useTranslations("flow.editor");
  const [open, setOpen] = useState(false);
  const fields = formOf(configOf(el));
  const link = configOf(el).library as { formId: string; version: number } | undefined;
  const linked = link && dir.forms.find((f) => f.id === link.formId);
  const [failed, setFailed] = useState(false);
  /** Copia os campos da versão publicada; o desenho guarda de onde vieram. */
  async function take(id: string) {
    if (!id || (fields.length && link?.formId !== id && !confirm(t("library.replace")))) return;
    setFailed(false);
    try {
      const f = await api.get<FormInfo>(`forms/${id}`);
      const form = f.spec!.fields;
      // Título do caso que cita um campo que não veio passa a usar o primeiro campo de texto.
      const title = str(configOf(el).title), first = form.find((x) => x.type === "text");
      const stale = [...title.matchAll(/data\.(\w+)/g)].some((x) => !form.some((y) => y.key === x[1]));
      setConfig(m, el, { form, library: { formId: id, version: f.version }, ...(el.businessObject.$type === "bpmn:StartEvent" && first && (!title || stale) ? { title: `{{data.${first.key}}}` } : {}) });
    } catch { setFailed(true); }
  }
  const name = el.businessObject.name || te("unnamed");
  return (
    <section className="rounded-ax border border-ax-border bg-ax-bg p-3 text-sm">
      <h3 className="flex items-center gap-2 font-medium"><ClipboardList aria-hidden className="size-4 text-ax-accent" />{t("form")}</h3>
      {fields.length ? <ul className="mt-2 grid gap-1 text-ax-muted">{fields.slice(0, 8).map((f) => <li key={f.key} className="flex justify-between gap-3"><span className="truncate">{f.label}{f.required && <span className="text-ax-accent"> *</span>}</span><span className="flex-none text-xs">{t(`types.${f.type}`)}</span></li>)}{fields.length > 8 && <li className="text-xs">{t("moreFields", { n: fields.length - 8 })}</li>}</ul>
        : <p className="mt-1 text-xs text-ax-muted">{t(el.businessObject.$type === "bpmn:StartEvent" ? "noStartForm" : "noTaskForm")}</p>}
      <button type="button" className={`${secondaryBtn} mt-3 w-full px-2.5 py-1.5 text-xs`} onClick={() => setOpen(true)}>{t(fields.length ? "edit" : "create")}</button>
      {link ? <div className="mt-3 border-t border-ax-border pt-3 text-xs text-ax-muted"><p>{linked ? t("library.linked", { name: linked.name, n: link.version }) : t("library.gone")}</p>
        <div className="mt-1.5 flex flex-wrap gap-3">{linked && linked.version! > link.version && <button type="button" className="text-ax-accent hover:underline" onClick={() => take(link.formId)}>{t("library.update", { n: linked.version! })}</button>}
          <button type="button" className="hover:text-ax-text hover:underline" onClick={() => setConfig(m, el, { library: undefined })}>{t("library.unlink")}</button></div></div>
        : dir.forms.length > 0 && <div className="mt-3"><Select label={t("library.use")} empty={te("choose")} value="" options={dir.forms.map((f) => ({ value: f.id, label: f.name }))} onChange={take} /></div>}
      {failed && <p role="alert" className="mt-2 text-xs text-ax-danger">{t("library.error")}</p>}
      {open && <FormDesigner title={t("title", { name })} initial={fields} others={stepForms(m, te("unnamed")).filter((s) => s.id !== el.id)} onSave={(form) => setConfig(m, el, { form, ...(JSON.stringify(form) !== JSON.stringify(fields) ? { library: undefined } : {}) })} onClose={() => setOpen(false)} />}
    </section>
  );
}

type Kind = "start" | "end" | "person" | "action" | "xor" | "and" | "timer" | "event" | "flow" | "lane" | "pool" | "call" | "other";
function kindOf(bo: Bo): Kind {
  switch (bo.$type) {
    case "bpmn:StartEvent": return "start";
    case "bpmn:Lane": return "lane";
    case "bpmn:Participant": return "pool";
    case "bpmn:EndEvent": return "end";
    case "bpmn:UserTask": return "person";
    case "bpmn:ServiceTask": return "action";
    case "bpmn:CallActivity": return "call";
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
  const process = use(IsProcess);
  const c = configOf(el);
  const f = (c.filter ?? {}) as Config;
  const set = (p: Config) => setConfig(m, el, p);
  if (process) return <><StepFormField m={m} el={el} dir={dir} /><Text label={t("start.caseTitle")} hint={t("start.caseTitleHint")} value={str(c.title)} max={200} tokens onCommit={(v) => set({ title: v })} /></>;
  const filter = (k: string, label: string, options: Option[]) => <Checks label={label} options={options} value={list(f[k])} onChange={(v) => set({ filter: { ...((configOf(el).filter ?? {}) as Config), [k]: v } })} />;
  /** Trocar de gatilho mantém o filtro, que é comum, e larga o que era só do anterior. */
  const change = (v: string) => setProps(m, el, { trigger: v, config: JSON.stringify(v === "manual" || v === "webhook.received" || trigger === "webhook.received" ? {} : { ...(c.filter ? { filter: c.filter } : {}), ...(c.condition ? { condition: c.condition } : {}), ...(v === "sla.warning" ? { minutesBefore: 60 } : {}) }) });
  return (
    <>
      <Select label={t("start.when")} value={trigger} empty={trigger ? undefined : t("choose")} options={TRIGGERS.filter((k) => k !== "form.submitted").map((k) => ({ value: k, label: tr(slug(k) as "manual") }))} onChange={change} />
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

/** Donos possíveis de uma raia ou etapa. */
function useOwners(dir: Directory): Option[] {
  const t = useTranslations("flow.editor");
  const tr = useTranslations("app.roles");
  return [...(use(IsProcess) ? [{ value: "starter", label: t("person.starter") }] : []), ...TASK_ROLES.map((r) => ({ value: r, label: t("person.anyRole", { role: tr(r) }) })),
    ...dir.teams.map((x) => ({ value: `team:${x.value}`, label: t("person.team", { name: x.label }) })), ...dir.people];
}

function LaneForm({ m, el, dir }: FormProps) {
  const t = useTranslations("flow.editor");
  const owners = useOwners(dir);
  const c = configOf(el);
  const own = svc(m, "elementRegistry").filter((e) => e.type === "bpmn:UserTask" && laneOf(m, e.businessObject)?.id === el.id && configOf(e).assignee !== "lane");
  return (
    <>
      <Select label={t("lane.owner")} hint={t("lane.ownerHint")} value={str(c.assignee)} empty={c.assignee ? undefined : t("choose")} options={owners} onChange={(v) => setConfig(m, el, { assignee: v })} />
      {own.length > 0 && <div className="rounded-ax-sm bg-ax-bg px-3 py-2.5 text-sm text-ax-muted"><p>{t("lane.ownTasks", { n: own.length, names: own.map((e) => e.businessObject.name || t("unnamed")).join(", ") })}</p>
        <button type="button" className={`${secondaryBtn} mt-2 px-2.5 py-1.5 text-xs`} onClick={() => own.forEach((e) => setConfig(m, e, { assignee: "lane" }))}>{t("lane.useForAll")}</button></div>}
    </>
  );
}

function PersonForm({ m, el, dir, labels }: FormProps & { labels: Labels }) {
  const t = useTranslations("flow.editor");
  const process = use(IsProcess);
  const hasForm = formOf(configOf(el)).length > 0;
  const owners = useOwners(dir);
  const lane = laneOf(m, el.businessObject);
  const laneOwner = lane && owners.find((o) => o.value === configOf(lane).assignee)?.label;
  const c = configOf(el);
  const set = (p: Config) => setConfig(m, el, p);
  const outcomes = (Array.isArray(c.outcomes) ? c.outcomes : []) as Outcome[];
  const setOutcomes = (v: Outcome[]) => set({ outcomes: v });
  const flag = (key: string, p: Partial<Outcome>) => setOutcomes(outcomes.map((x) => (x.key === key ? { ...x, ...p } : x)));
  return (
    <>
      <Select label={t("person.who")} value={str(c.assignee)} empty={c.assignee ? undefined : t("choose")} onChange={(v) => set({ assignee: v })}
        hint={c.assignee === "lane" && lane ? (laneOwner ? t("person.laneOwner", { owner: laneOwner }) : t("person.laneNoOwner")) : undefined}
        options={[...(lane || c.assignee === "lane" ? [{ value: "lane", label: t("person.lane", { name: lane?.businessObject.name || "—" }) }] : []), ...(process ? [] : [{ value: "ticket_assignee", label: t("person.ticketAssignee") }]), ...owners]} />
      <StepFormField m={m} el={el} dir={dir} />
      <Text label={t("person.instructions")} value={str(c.instructions)} multiline max={2000} tokens onCommit={(v) => set({ instructions: v })} />
      <fieldset className="text-sm">
        <legend className="mb-1 font-medium">{t("person.outcomes")}</legend>
        <p className="mb-2 text-xs text-ax-muted">{t("person.outcomesHint")}</p>
        <ul className="space-y-1.5">{outcomes.map((o, i) => (
          <li key={o.key} className="flex flex-wrap items-end gap-1.5"><div className="flex-1"><Text label={t("person.option", { n: i + 1 })} value={o.label} max={60}
            onCommit={(v) => { const cur = (configOf(el).outcomes ?? []) as Outcome[]; setOutcomes(cur.map((x) => (x.key === o.key ? { ...x, label: v || x.label } : x))); }} /></div>
            <button type="button" className={iconBtn} aria-label={t("person.removeOption", { name: o.label })} title={t("person.removeOption", { name: o.label })} onClick={() => setOutcomes(outcomes.filter((x) => x.key !== o.key))}><Trash2 aria-hidden className="size-4" /></button>
            <div className="grid w-full gap-1 text-xs">
              <Check label={t("person.commentRequired")} checked={!!o.commentRequired} onChange={(v) => flag(o.key, { commentRequired: v || undefined })} />
              {hasForm && <Check label={t("person.optionalForm")} checked={!!o.optionalForm} onChange={(v) => flag(o.key, { optionalForm: v || undefined })} />}</div></li>
        ))}</ul>
        {outcomes.length < 6 && <button type="button" className={`${secondaryBtn} mt-2 px-2.5 py-1.5 text-xs`} onClick={() => { const label = t("person.newOption", { n: outcomes.length + 1 }); setOutcomes([...outcomes, { key: outcomeKey(label, outcomes.map((o) => o.key)), label }]); }}><Plus aria-hidden className="size-3.5" />{t("person.addOption")}</button>}
        {needsPaths(el) && <div className="mt-3 rounded-ax-sm border border-ax-info/40 bg-ax-info/10 px-3 py-2.5"><p className="text-xs">{t("person.pathsHint")}</p>
          <button type="button" className={`${secondaryBtn} mt-2 px-2.5 py-1.5 text-xs`} onClick={() => createPaths(m, el, labels)}><GitBranch aria-hidden className="size-3.5" />{t("person.createPaths")}</button></div>}
      </fieldset>
      {process && <Check label={t("person.notStarter")} checked={!!c.notStarter} onChange={(v) => set({ notStarter: v || undefined })} />}
      {process && <div><Check label={t("person.shared")} checked={!!c.shared} onChange={(v) => set({ shared: v || undefined })} /><p className="mt-1 text-xs text-ax-muted">{t("person.sharedHint")}</p></div>}
      <Duration label={t("person.due")} hint={t("person.dueHint")} value={str(c.dueIn) || undefined} onChange={(v) => set({ dueIn: v })} />
      {!!c.dueIn && <>
        <Check label={t("person.businessHours")} checked={c.businessHours !== false} onChange={(v) => set({ businessHours: v })} />
        <Select label={t("person.onOverdue")} value={str(c.onOverdue) || "notify"} options={[{ value: "notify", label: t("person.overdueNotify") }, { value: "escalate", label: t("person.overdueEscalate") }]} onChange={(v) => set({ onOverdue: v })} /></>}
    </>
  );
}

/** Início, campos e fins dos processos que o desenho chama. */
function useContracts(ids: string[]) {
  const [found, setFound] = useState<Record<string, Contract | null>>({});
  const key = [...new Set(ids)].sort().join();
  useEffect(() => {
    let alive = true;
    for (const id of key.split(",").filter(Boolean)) api.get<Contract>(`flows/${id}/contract`).then((c) => c, () => null).then((c) => { if (alive) setFound((f) => ({ ...f, [id]: c })); });
    return () => { alive = false; };
  }, [key]);
  return found;
}

/** Etapa que inicia outro processo: o que mandar para o começo dele e o que trazer quando ele acabar. */
function CallForm({ m, el, dir }: FormProps) {
  const t = useTranslations("flow.editor");
  const c = configOf(el);
  const flowId = str(c.flowId);
  const contract = useContracts(flowId ? [flowId] : [])[flowId];
  const mine = [...new Map(stepForms(m, "").filter((s) => s.id !== el.id).flatMap((s) => s.fields).filter((f) => f.type !== "info").map((f) => [f.key, f])).values()];
  const map = (c.map ?? {}) as Record<string, string>;
  const back = formOf(c);
  const asks = contract?.start.filter((f) => f.type !== "info") ?? [];
  // Campo de mesma chave e tipo entra ligado; o resto a pessoa escolhe.
  const auto = Object.fromEntries(asks.flatMap((f) => { const x = mine.find((y) => y.key === f.key && fits(y, f)); return !(f.key in map) && x ? [[f.key, x.key]] : []; }));
  const suggest = Object.keys(auto).length > 0 && !Object.keys(map).length;
  return (
    <>
      <Select label={t("call.which")} hint={t(dir.processes.length ? "call.whichHint" : "call.none")} empty={flowId ? undefined : t("choose")} options={dir.processes} value={flowId} onChange={(v) => setConfig(m, el, { flowId: v }, true)} />
      {flowId && contract === null && <p role="alert" className="rounded-ax-sm bg-ax-bg px-3 py-2 text-sm text-ax-warning">{t("call.gone")}</p>}
      {contract && <>
        <Link href={`/processes/${flowId}`} target="_blank" className="inline-flex items-center gap-1.5 justify-self-start text-xs text-ax-accent hover:underline"><ExternalLink aria-hidden className="size-3.5" />{t("call.open")}</Link>
        <section className="grid gap-3 rounded-ax border border-ax-border bg-ax-bg p-3">
          <div><h3 className="text-sm font-medium">{t("call.send")}</h3><p className="mt-0.5 text-xs text-ax-muted">{t(asks.length ? "call.sendHint" : "call.sendNothing")}</p></div>
          {suggest && <button type="button" className={`${secondaryBtn} justify-self-start px-2.5 py-1.5 text-xs`} onClick={() => setConfig(m, el, { map: auto })}>{t("call.match", { n: Object.keys(auto).length })}</button>}
          {asks.map((f) => <Select key={f.key} label={`${f.label}${f.required ? " *" : ""}`} empty={f.required && !map[f.key] ? t("choose") : t("call.leaveEmpty")} value={map[f.key] ?? ""}
            options={mine.filter((x) => fits(x, f)).map((x) => ({ value: x.key, label: x.label }))} hint={mine.some((x) => fits(x, f)) ? undefined : t("call.noField")} onChange={(v) => setConfig(m, el, { map: { ...map, [f.key]: v } })} />)}
        </section>
        <section className="grid gap-2 rounded-ax border border-ax-border bg-ax-bg p-3">
          {!contract.fields.length && <p className="text-xs text-ax-muted">{t("call.bringNothing")}</p>}
          <Checks label={t("call.bring")} hint={t("call.bringHint")} value={back.map((f) => f.key)} options={contract.fields.map((f) => ({ value: f.key, label: f.label }))}
            onChange={(v) => setConfig(m, el, { form: v.flatMap((k) => contract.fields.find((f) => f.key === k) ?? back.find((f) => f.key === k) ?? []) })} />
        </section>
        {contract.ends.length > 1 && <p className="rounded-ax-sm bg-ax-bg px-3 py-2 text-xs text-ax-muted">{t("call.endsHint", { list: contract.ends.map((e) => e.name ?? t("unnamed")).join(", ") })}</p>}</>}
    </>
  );
}

/** Ao trocar de ação, a configuração começa do zero: os campos não têm nada em comum. */
const FRESH: Record<(typeof ACTIONS)[number], Config> = {
  "ticket.create": { type: "incident", priority: "medium" }, "ticket.update": {}, "ticket.assign": { mode: "least_busy" }, "ticket.comment": { visibility: "internal" }, notify: { to: ["assignee"], title: "#{{ticket.number}} {{ticket.subject}}" }, "ai.propose": { allow: ["reply"] }, webhook: {}, "record.save": {},
};

function ActionForm({ m, el, dir }: FormProps) {
  const t = useTranslations("flow.editor");
  const e = useEnums();
  const action = el.businessObject.taskType ?? "";
  const c = configOf(el);
  const set = (p: Config) => setConfig(m, el, p);
  const none = t("keep");
  const to = list(c.to);
  const process = use(IsProcess);
  const hasTicket = useHasTicket(m);
  // Sem chamado no processo, ações sobre chamado não têm em que agir.
  const actions = ACTIONS.filter((k) => !process || hasTicket || k === action || ["notify", "ticket.create", "webhook", "record.save"].includes(k));
  return (
    <>
      <Select label={t("action.what")} value={action} empty={action ? undefined : t("choose")} options={actions.map((k) => ({ value: k, label: t(`actions.${slug(k) as "notify"}`) }))}
        onChange={(v) => setProps(m, el, { taskType: v, config: JSON.stringify(process && v === "notify" ? itemOf("notify" satisfies ItemKey, true).config : FRESH[v as "notify"]) })} />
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
        <Checks label={t("action.to")} value={to} onChange={(v) => set({ to: v })} options={[...RECIPIENTS.filter((r) => !process || hasTicket || !["assignee", "team"].includes(r) || to.includes(r)).map((r) => ({ value: r, label: t(`recipients.${r}`) })), ...dir.people]} />
        <Text label={t("action.title")} value={str(c.title)} tokens onCommit={(v) => set({ title: v })} />
        <Text label={t("action.bodyOptional")} value={str(c.body)} multiline max={1000} tokens onCommit={(v) => set({ body: v })} /></>}
      {action === "ai.propose" && <>
        <Text label={t("action.instruction")} hint={t("action.instructionHint")} value={str(c.instruction)} multiline max={2000} onCommit={(v) => set({ instruction: v })} />
        <Checks label={t("action.allow")} value={list(c.allow)} options={AI_FIELDS.map((k) => ({ value: k, label: t(`aiFields.${k}`) }))} onChange={(v) => set({ allow: v })} />
        <p className="rounded-ax-sm bg-ax-bg px-3 py-2 text-xs text-ax-muted">{t("action.aiApproval")}</p></>}
      {action === "record.save" && <RecordSave dir={dir} m={m} value={str(c.formId)} onChange={(v) => set({ formId: v })} />}
      {action === "webhook" && <Select label={t("action.endpoint")} hint={t(dir.hooks.length ? "action.endpointHint" : "action.noEndpoints")} empty={c.endpointId ? undefined : t("choose")} options={dir.hooks} value={str(c.endpointId)} onChange={(v) => set({ endpointId: v })} />}
    </>
  );
}

/** Cadastro que recebe os dados e o que falta no processo para ele aceitar. */
function RecordSave({ dir, m, value, onChange }: { dir: Directory; m: Modeler; value: string; onChange: (id: string) => void }) {
  const t = useTranslations("flow.editor");
  const options = dir.forms.filter((f) => f.keepRecords).map((f) => ({ value: f.id, label: f.name }));
  return <><Select label={t("action.registry")} hint={t(options.length ? "action.registryHint" : "action.noRegistries")} empty={value ? undefined : t("choose")} options={options} value={value} onChange={onChange} />{value && <RecordFields key={value} id={value} m={m} />}</>;
}
function RecordFields({ id, m }: { id: string; m: Modeler }) {
  const t = useTranslations("flow.editor");
  const { data } = useResource<FormInfo>(`forms/${id}`);
  const have = new Set(allFields(m).map((f) => f.key));
  const fields = (data?.spec?.fields ?? []).filter((f) => f.type !== "info");
  if (!fields.length) return null;
  return <div className="rounded-ax-sm bg-ax-bg px-3 py-2.5 text-sm"><p className="mb-1.5 text-xs text-ax-muted">{t("action.recordFields")}</p>
    <ul className="grid gap-1">{fields.map((f) => <li key={f.key} className="flex justify-between gap-3"><span className="truncate">{f.label}</span><span className={`flex-none text-xs ${have.has(f.key) ? "text-ax-success" : f.required ? "text-ax-danger" : "text-ax-muted"}`}>{t(have.has(f.key) ? "action.fieldFound" : f.required ? "action.fieldMissing" : "action.fieldEmpty")}</span></li>)}</ul></div>;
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

/** O processo abre um chamado em alguma etapa. */
const useHasTicket = (m: Modeler) => svc(m, "elementRegistry").filter((e) => e.businessObject.taskType === "ticket.create").length > 0;

// ---------- Decisão ----------
/** Campos dos formulários e totais das tabelas, cada um com o tipo de valor que aceita. */
function useCaseSources(m: Modeler, dir: Directory): Source[] {
  const t = useTranslations("flow.editor");
  return allFields(m).flatMap((f): Source[] => {
    const s = { path: `data.${f.key}`, label: f.label, values: [] };
    switch (f.type) {
      case "number": case "money": return [{ ...s, input: "number" }];
      case "date": return [{ ...s, input: "date" }];
      case "text": case "textarea": return [{ ...s, input: "text" }];
      case "select": return [{ ...s, values: (f.options ?? []).map((o) => ({ value: o, label: o })) }];
      case "boolean": return [{ ...s, values: [{ value: true, label: t("yes") }, { value: false, label: t("no") }] }];
      case "record": return [{ ...s, path: `${s.path}.name`, input: "text" }];
      case "person": return [{ ...s, path: `${s.path}.id`, values: dir.people }].filter((x) => x.values.length);
      case "client": return [{ ...s, path: `${s.path}.id`, values: dir.clients }].filter((x) => x.values.length);
      case "table": return (f.columns ?? []).filter((c) => c.type === "money").map((c) => ({ path: `totals.${f.key}.${c.key}`, label: t("condition.tableTotal", { table: f.label, column: c.label }), values: [], input: "number" as const }));
      default: return [];
    }
  });
}

function useTicketSources(dir: Directory): Source[] {
  const t = useTranslations("flow.editor");
  const e = useEnums();
  const yesNo = [{ value: true, label: t("yes") }, { value: false, label: t("no") }];
  const out: Source[] = [
    { path: "ticket.priority", label: t("ticketFields.priority"), values: e.priorities }, { path: "ticket.status", label: t("ticketFields.status"), values: e.statuses }, { path: "ticket.type", label: t("ticketFields.type"), values: e.types },
    { path: "ticket.contactVip", label: t("ticketFields.vip"), values: yesNo }, { path: "ticket.resolutionBreached", label: t("ticketFields.breached"), values: yesNo },
    { path: "ticket.assigneeId", label: t("ticketFields.assigneeId"), values: [{ value: null, label: t("nobody") }, ...dir.people] },
    { path: "ticket.categoryRootId", label: t("ticketFields.categoryRootId"), values: [{ value: null, label: t("none") }, ...dir.rootCategories] },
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
  const fields = useCaseSources(m, dir);
  const process = use(IsProcess);
  const hasTicket = useHasTicket(m);
  const seen = new Set<string>([gateway.id]);
  const before: Bo[] = [];
  for (let layer = [gateway]; layer.length;) {
    const next = layer.flatMap((n) => (n.incoming ?? []).map((f) => f.sourceRef!)).filter((n) => n && !seen.has(n.id) && !!seen.add(n.id));
    before.push(...next); layer = next;
  }
  const contracts = useContracts(before.flatMap((n) => { const e = n.$type === "bpmn:CallActivity" && svc(m, "elementRegistry").get(n.id); return e ? [str(configOf(e).flowId)] : []; }));
  const steps = before.flatMap((n): Source[] => {
    const el = svc(m, "elementRegistry").get(n.id);
    if (!el) return [];
    const name = n.name || t("unnamed");
    const c = configOf(el);
    if (n.$type === "bpmn:UserTask") {
      const o = (Array.isArray(c.outcomes) ? c.outcomes : []) as Outcome[];
      return o.length ? [{ path: `steps.${n.id}.outcome`, label: t("condition.answer", { name }), values: o.map((x) => ({ value: x.key, label: x.label })) }] : [];
    }
    if (n.$type === "bpmn:CallActivity") {
      const ends = contracts[str(c.flowId)]?.ends ?? [];
      return ends.length ? [{ path: `steps.${n.id}.outcome`, label: t("condition.ended", { name }), values: ends.map((x) => ({ value: x.id, label: x.name ?? t("unnamed") })) }] : [];
    }
    if (n.taskType === "ai.propose") return [{ path: `steps.${n.id}.decision`, label: t("condition.aiDecision", { name }), values: (["approved", "rejected", "no_change", "expired"] as const).map((k) => ({ value: k, label: t(`aiDecisions.${k}`) })) }];
    if (n.eventDefinitions?.[0]?.$type === "bpmn:MessageEventDefinition") return [{ path: `steps.${n.id}.timedOut`, label: t("condition.wait", { name }), values: [{ value: true, label: t("condition.timedOut") }, { value: false, label: t("condition.arrived") }] }];
    return [];
  });
  return [...steps, ...fields, ...(process && !hasTicket ? [] : ticket)];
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
