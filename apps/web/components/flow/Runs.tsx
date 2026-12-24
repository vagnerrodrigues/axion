"use client";

import { ArrowLeft, Ban, CircleCheck, CircleDot, CircleX, Clock3, UserRoundPlus, RotateCcw, type LucideIcon } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { useMe } from "@/components/desk/AppShell";
import { btn, card, Empty, ghostBtn, input, Page } from "@/components/desk/ui";
import { Segmented, Toasts, useToasts } from "@/components/desk/ticket/parts";
import { Link, usePathname, useRouter } from "@/i18n/navigation";
import { api } from "@/lib/desk/api";
import { canManageFlows, flowBase, RUN_STATUSES, type FlowKind, type FlowRow, type Run, type RunJob, type RunRow, type Runs, type RunStatus, type RunStep } from "@/lib/flow";
import { DataView } from "./form/FormFields";
import { FlowDiagram, type Marks } from "./FlowDiagram";
import { Pending, RunStatusPill, Shell, useActionError, useFailure, useResource, useTook, useTriggerLabel } from "./common";

/** Todas as execuções da organização; os filtros moram no endereço. */
export function RunsPage() {
  const t = useTranslations("flow.runs");
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const raw = params.get("status") ?? "";
  const status = (RUN_STATUSES as readonly string[]).includes(raw) ? raw : "";
  const flowId = params.get("flowId") ?? "";
  const kind: FlowKind = params.get("kind") === "automation" ? "automation" : "process";
  const { data: flows } = useResource<FlowRow[]>(`flows?kind=${kind}`);
  const query = new URLSearchParams({ kind, ...(status && { status }), ...(flowId && { flowId }) }).toString();
  const set = (key: "status" | "flowId", value: string) => {
    const next = new URLSearchParams(query);
    if (value) next.set(key, value); else next.delete(key);
    router.replace(next.size ? `${pathname}?${next}` : pathname, { scroll: false });
  };
  return (
    <Shell>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <Segmented label={t("kindLabel")} value={kind} onChange={(k) => router.replace(`${pathname}?kind=${k}`, { scroll: false })} options={[{ value: "process", label: t("kinds.process") }, { value: "automation", label: t("kinds.automation") }]} />
        <label className="grid gap-1 text-xs text-ax-muted">{t(kind === "process" ? "process" : "flow")}
          <select className={`${input} text-ax-text`} value={flowId} onChange={(e) => set("flowId", e.target.value)}>
            <option value="">{t("all")}</option>{flows?.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-xs text-ax-muted">{t("status")}
          <select className={`${input} text-ax-text`} value={status} onChange={(e) => set("status", e.target.value)}>
            <option value="">{t("all")}</option>{RUN_STATUSES.map((s) => <option key={s} value={s}><StatusText s={s} /></option>)}
          </select>
        </label>
      </div>
      <RunList key={query} query={query} />
    </Shell>
  );
}
function StatusText({ s }: { s: RunStatus }) { return <>{useTranslations("flow.runStatus")(s)}</>; }

/** Primeira página se atualiza sozinha; as antigas entram com "mostrar mais". */
export function RunList({ query, hideFlow }: { query: string; hideFlow?: boolean }) {
  const t = useTranslations("flow.runs");
  const { data, error } = useResource<Runs>(`flows/instances?${query}`, 15_000);
  const [older, setOlder] = useState<Runs | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!data) return <Pending error={error} />;
  if (!data.items.length) return <Empty>{t(query ? "noMatch" : "empty")}</Empty>;
  const next = older ? older.nextBefore : data.nextBefore;
  const seen = new Set(data.items.map((x) => x.id));
  const items = [...data.items, ...(older?.items.filter((x) => !seen.has(x.id)) ?? [])];
  async function more() {
    setBusy(true); setFailed(false);
    try {
      const r = await api.get<Runs>(`flows/instances?${new URLSearchParams([...new URLSearchParams(query), ["before", next!]])}`);
      setOlder((o) => ({ items: [...(o?.items ?? []), ...r.items], nextBefore: r.nextBefore }));
    } catch { setFailed(true); }
    setBusy(false);
  }
  return (
    <>
      <ul className={`${card} divide-y divide-ax-border`}>{items.map((r) => <RunItem key={r.id} r={r} hideFlow={hideFlow} />)}</ul>
      {failed && <p role="alert" className="mt-3 text-sm text-ax-danger">{t("moreError")}</p>}
      {next && <div className="mt-4 text-center"><button type="button" className={ghostBtn} disabled={busy} onClick={more}>{t("more")}</button></div>}
    </>
  );
}

export function RunItem({ r, hideFlow, hideTicket }: { r: RunRow; hideFlow?: boolean; hideTicket?: boolean }) {
  const t = useTranslations("flow.runs");
  const format = useFormatter();
  const failure = useFailure();
  const trigger = useTriggerLabel();
  return (
    <li>
      <Link href={`/flows/runs/${r.id}`} className="block px-5 py-3.5 transition-colors hover:bg-ax-surface-2">
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span className="font-medium">{r.number != null ? `#${r.number} ${r.title ?? r.flowName}` : hideFlow ? trigger(r.triggerType) : r.flowName}</span><RunStatusPill s={r.status} />
          <time dateTime={r.startedAt} className="ml-auto text-xs text-ax-muted">{format.dateTime(new Date(r.startedAt), { dateStyle: "short", timeStyle: "short" })}</time>
        </span>
        {r.number != null && <span className="mt-1 block truncate text-sm text-ax-muted">{[hideFlow ? null : r.flowName, r.startedBy].filter(Boolean).join(" · ")}</span>}
        {!hideTicket && r.ticketNumber != null && <span className="mt-1 block truncate text-sm text-ax-muted">#{r.ticketNumber} {r.ticketSubject}</span>}
        {r.status === "failed" && <span className="mt-1 block text-sm text-ax-danger">{failure(r.error)}</span>}
        {r.status === "running" && !!r.waitingOn?.length && (
          <span className="mt-1 block text-sm text-ax-muted">{t("waitingOn", { list: format.list([...new Set(r.waitingOn.map((w) => w.name ?? t(`kind.${w.kind}`)))]) })}</span>
        )}
      </Link>
    </li>
  );
}

/** Uma execução: o que está parado esperando e a linha do tempo de cada etapa. */
export function RunDetail({ id }: { id: string }) {
  const t = useTranslations("flow.runs");
  const me = useMe();
  const format = useFormatter();
  const trigger = useTriggerLabel();
  const failure = useFailure();
  const errorText = useActionError();
  const took = useTook();
  const { data: r, error, reload } = useResource<Run>(`flows/instances/${id}`, 10_000);
  const { toasts, push } = useToasts();
  const [busy, setBusy] = useState(false);
  if (!r) return <Page title={t("detailTitle")}><Pending error={error} /></Page>;
  const manage = canManageFlows(me.role) && !me.support;
  const marks: Marks = {
    ...Object.fromEntries(r.steps.filter((s) => s.nodeId && s.event !== "failed").map((s) => [s.nodeId!, "done" as const])),
    ...Object.fromEntries(r.jobs.map((j) => [j.nodeId, j.status === "failed" ? "fail" as const : "wait" as const])),
  };
  async function act(kind: "cancel" | "retry") {
    if (kind === "cancel" && !confirm(t("cancelConfirm"))) return;
    setBusy(true);
    try { await api.post(`flows/instances/${id}/${kind}`, {}); push("success", t(kind === "cancel" ? "cancelled" : "retried")); }
    catch (e) { push("error", errorText(e)); }
    await reload(); setBusy(false);
  }
  return (
    <Page title={<span className="flex flex-wrap items-center gap-3">{r.number != null ? `#${r.number} ${r.title ?? r.flowName}` : r.flowName}<RunStatusPill s={r.status} /></span>}
      actions={manage && (r.status === "running" || r.status === "failed") && <>
        {r.status === "failed" && <button type="button" className={`${btn} inline-flex items-center gap-2`} disabled={busy} onClick={() => act("retry")}><RotateCcw aria-hidden className="size-4" />{t("retry")}</button>}
        <button type="button" className={ghostBtn} disabled={busy} onClick={() => act("cancel")}>{t("cancel")}</button>
      </>}>
      <Link href={`/flows/runs?kind=${r.kind}`} className="-mt-3 mb-5 inline-flex items-center gap-1.5 text-sm text-ax-muted hover:text-ax-text"><ArrowLeft aria-hidden className="size-4" />{t("back")}</Link>
      <dl className={`${card} mb-6 grid gap-x-8 gap-y-4 p-5 text-sm sm:grid-cols-2 lg:grid-cols-4`}>
        {r.kind === "process" && <Fact label={t("process")}><Link className="hover:text-ax-accent" href={`/processes/${r.flowId}`}>{r.flowName}</Link></Fact>}
        {(r.kind === "automation" || r.ticketId) && <Fact label={t("ticket")}>{r.ticketId ? <Link className="text-ax-accent hover:underline" href={`/tickets/${r.ticketId}`}>#{r.ticketNumber} {r.ticketSubject}</Link> : "—"}</Fact>}
        <Fact label={t("startedBy")}>{r.startedBy ? t("person", { name: r.startedBy }) : trigger(r.triggerType)}</Fact>
        <Fact label={t("version")}><Link className="hover:text-ax-accent" href={`${flowBase(r.kind)}/${r.flowId}`}>{t("versionN", { n: r.version })}</Link></Fact>
        <Fact label={t("started")}>{format.dateTime(new Date(r.startedAt), { dateStyle: "short", timeStyle: "medium" })}{r.finishedAt && <span className="text-ax-muted"> · {t("took", { time: took(r.startedAt, r.finishedAt) })}</span>}</Fact>
      </dl>
      <section className={`${card} mb-6 p-3`}><FlowDiagram xml={r.xml} marks={marks} label={r.flowName} /></section>
      {r.status === "failed" && <p role="alert" className="mb-6 rounded-ax border border-ax-danger/40 bg-ax-danger/10 px-4 py-3 text-sm">{failure(r.error)}</p>}
      {r.status === "running" && r.jobs.length > 0 && (
        <section className="mb-6"><h2 className="mb-3 font-semibold">{t("now")}</h2>
          <ul className={`${card} divide-y divide-ax-border`}>{r.jobs.map((j) => <JobItem key={j.id} j={j} ticketId={r.ticketId} process={r.kind === "process"} />)}</ul></section>
      )}
      {r.fields.length > 0 && <section className="mb-6"><h2 className="mb-3 font-semibold">{t("data")}</h2><div className={`${card} p-5`}><DataView fields={r.fields} data={r.data} currency={r.currency} /></div></section>}
      <h2 className="mb-3 font-semibold">{t("timeline")}</h2>
      <ol className={`${card} p-5`}>{r.steps.map((s, i) => <StepItem key={s.id} s={s} last={i === r.steps.length - 1} />)}</ol>
      <Toasts toasts={toasts} />
    </Page>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="min-w-0"><dt className="text-xs text-ax-muted">{label}</dt><dd className="mt-0.5 break-words">{children}</dd></div>;
}

function JobItem({ j, ticketId, process }: { j: RunJob; ticketId: string | null; process: boolean }) {
  const t = useTranslations("flow.runs");
  const tr = useTranslations("app.roles");
  const failure = useFailure();
  const format = useFormatter();
  const at = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "short", timeStyle: "short" });
  const owner = j.assigneeName ?? (j.assigneeRole ? tr(j.assigneeRole) : null);
  return (
    <li className="px-5 py-3.5 text-sm">
      <p className="flex flex-wrap items-center gap-x-3"><span className="font-medium">{j.nodeName ?? t(`kind.${j.kind}`)}</span><span className="text-ax-muted">{t(`kind.${j.kind}`)}</span></p>
      {owner && <p className="mt-1 text-ax-muted">{t("with", { name: owner })}</p>}
      {j.dueAt && <p className={`mt-1 ${j.overdueAt ? "text-ax-danger" : "text-ax-muted"}`}>{t(j.overdueAt ? "overdueSince" : "dueAt", { when: at(j.dueAt) })}</p>}
      {(j.kind === "timer" || j.kind === "message") && j.runAfter && <p className="mt-1 text-ax-muted">{t("until", { when: at(j.runAfter) })}</p>}
      {j.kind === "action" && j.error && j.runAfter && <p className="mt-1 text-ax-warning">{t("retrying", { reason: failure(j.error), when: at(j.runAfter) })}</p>}
      {j.kind === "task" && process && <Link href={`/flows/tasks/${j.id}`} className="mt-1 inline-block text-ax-accent hover:underline">{t("openTask")}</Link>}
      {j.kind === "approval" && ticketId && <Link href={`/tickets/${ticketId}`} className="mt-1 inline-block text-ax-accent hover:underline">{t("decideOnTicket")}</Link>}
    </li>
  );
}

const STEP: Record<RunStep["event"], { icon: LucideIcon; tone: string }> = {
  entered: { icon: CircleDot, tone: "text-ax-info" }, completed: { icon: CircleCheck, tone: "text-ax-success" }, failed: { icon: CircleX, tone: "text-ax-danger" },
  retried: { icon: RotateCcw, tone: "text-ax-warning" }, reassigned: { icon: UserRoundPlus, tone: "text-ax-info" }, overdue: { icon: Clock3, tone: "text-ax-warning" }, cancelled: { icon: Ban, tone: "text-ax-muted" },
};
const NODES = ["startEvent", "endEvent", "serviceTask", "userTask", "exclusiveGateway", "parallelGateway", "timerEvent", "messageEvent"] as const;

function StepItem({ s, last }: { s: RunStep; last: boolean }) {
  const t = useTranslations("flow.runs");
  const format = useFormatter();
  // Início, fim e decisão acontecem na hora: não há "iniciada" e "concluída" para contar.
  const instant = s.event === "entered" && ["startEvent", "endEvent", "exclusiveGateway", "parallelGateway"].includes(s.nodeType ?? "");
  const S = instant ? STEP.completed : STEP[s.event];
  const type = (NODES as readonly string[]).includes(s.nodeType ?? "") ? t(`node.${s.nodeType as "startEvent"}`) : "";
  return (
    <li className="flex gap-3">
      <span aria-hidden className="flex flex-col items-center"><S.icon className={`size-[18px] ${S.tone}`} />{!last && <span className="w-px flex-1 bg-ax-border" />}</span>
      <div className="min-w-0 flex-1 pb-5 text-sm">
        <p className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-medium">{s.nodeName ?? (type || t("run"))}</span><span className="text-ax-muted">{instant ? (s.nodeName ? type : "") : t(`event.${s.event}`)}</span>
          <time dateTime={s.createdAt} className="ml-auto text-xs tabular-nums text-ax-muted">{format.dateTime(new Date(s.createdAt), { dateStyle: "short", timeStyle: "medium" })}</time>
        </p>
        <StepDetail s={s} />
      </div>
    </li>
  );
}

/** O resultado da etapa em uma frase. O que não tem frase própria fica de fora: o dado bruto segue na API. */
function StepDetail({ s }: { s: RunStep }) {
  const t = useTranslations("flow.runs.detail");
  const tr = useTranslations("app.roles");
  const failure = useFailure();
  const d = s.detail ?? {};
  const str = (k: string) => (typeof d[k] === "string" ? (d[k] as string) : "");
  const lines: string[] = [];
  if (s.event === "failed") lines.push(failure(str("error")));
  if (s.event === "reassigned") lines.push(t("reassignedTo", { to: str("to") || (str("toRole") ? tr(str("toRole") as "admin") : "—") }));
  if (s.event === "overdue") lines.push(t(d.escalated ? "escalated" : "warned"));
  if (s.event === "completed") {
    if (d.timedOut === true) lines.push(t("timedOut"));
    if (d.timedOut === false) lines.push(t("arrived"));
    if (Array.isArray(d.changed)) lines.push(d.changed.length ? t("changed", { n: d.changed.length }) : t("unchanged"));
    if (typeof d.recipients === "number") lines.push(t("notified", { n: d.recipients }));
    if (d.messageId && !d.decision) lines.push(t("commented"));
    if (typeof d.status === "number") lines.push(t("delivered", { endpoint: str("endpoint"), status: d.status }));
    const decision = str("decision");
    if (["approved", "rejected", "expired", "no_change"].includes(decision)) lines.push(t(`decision.${decision as "approved"}`));
    if (str("outcome") && str("outcome") !== "done") lines.push(t("outcome", { value: str("label") || str("outcome") }));
  }
  if (s.actorName) lines.push(t("by", { name: s.actorName }));
  return <>
    {lines.length > 0 && <p className="mt-0.5 text-ax-muted">{lines.join(" · ")}</p>}
    {(str("comment") || str("reason")) && <p className="mt-1 whitespace-pre-wrap rounded-ax-sm bg-ax-bg px-3 py-2">{str("comment") || str("reason")}</p>}
  </>;
}
