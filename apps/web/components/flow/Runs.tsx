"use client";

import { ArrowLeft, Ban, ChartNoAxesColumn, CircleCheck, CircleDot, CircleX, Clock3, ListChecks, UserRoundPlus, RotateCcw, type LucideIcon } from "lucide-react";
import { useFormatter, useLocale, useNow, useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import { useRef, useState } from "react";
import { useMe } from "@/components/desk/AppShell";
import { btn, card, Empty, ghostBtn, input, Page } from "@/components/desk/ui";
import { Segmented, Toasts, useToasts } from "@/components/desk/ticket/parts";
import { Link, usePathname, useRouter } from "@/i18n/navigation";
import { api } from "@/lib/desk/api";
import { canManageFlows, canSeeInsights, flowBase, RUN_STATUSES, type CaseLink, type FlowKind, type FlowRow, type Run, type RunJob, type RunRow, type Runs, type RunStatus, type RunStep, type Waiting } from "@/lib/flow";
import { ChangesView, DataView } from "./form/FormFields";
import { FlowDiagram, TrailLegend, type Marks } from "./FlowDiagram";
import { CopyLine } from "./HookPanel";
import { InsightsPanel, periodOf } from "./Insights";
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
  const me = useMe();
  const q = params.get("q")?.slice(0, 100) ?? "", late = params.get("late") === "true";
  const query = new URLSearchParams({ kind, ...(status && { status }), ...(flowId && { flowId }), ...(q && { q }), ...(late && { late: "true" }) }).toString();
  const wait = useRef<ReturnType<typeof setTimeout>>(undefined);
  const set = (key: "status" | "flowId" | "q" | "late", value: string) => {
    const next = new URLSearchParams(query);
    if (value) next.set(key, value); else next.delete(key);
    router.replace(next.size ? `${pathname}?${next}` : pathname, { scroll: false });
  };
  const insights = kind === "process" && canSeeInsights(me.role);
  const views = insights && <Segmented label={t("viewLabel")} value={params.get("view") === "panel" ? "panel" : "cases"} onChange={(v) => router.replace(`${pathname}?${v === "panel" ? "view=panel" : "kind=process"}${flowId && `&flowId=${flowId}`}`, { scroll: false })}
    options={[{ value: "cases", label: t("views.cases"), icon: ListChecks }, { value: "panel", label: t("views.panel"), icon: ChartNoAxesColumn }]} />;
  if (insights && params.get("view") === "panel") return (
    <Shell actions={views}><InsightsPanel flowId={flowId} days={periodOf(params.get("days"))} onDays={(d) => router.replace(`${pathname}?view=panel&days=${d}${flowId && `&flowId=${flowId}`}`, { scroll: false })} /></Shell>
  );
  return (
    <Shell actions={views}>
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
        <input type="search" className={`${input} w-full sm:w-72`} defaultValue={q} maxLength={100} placeholder={t("search")} aria-label={t("search")}
          onChange={(e) => { const v = e.target.value.trim(); clearTimeout(wait.current); wait.current = setTimeout(() => set("q", v), 350); }} />
        {kind === "process" && <button type="button" aria-pressed={late} onClick={() => set("late", late ? "" : "true")} className={`rounded-full border px-3 py-1.5 text-sm ${late ? "border-ax-danger bg-ax-danger/15 text-ax-text" : "border-ax-border text-ax-muted hover:text-ax-text"}`}>{t("onlyLate")}</button>}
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
        {r.number != null && <span className="mt-1 block truncate text-sm text-ax-muted">{[hideFlow ? null : r.flowName, r.startedBy, r.requesterCompany, r.origin !== "team" && t(`origin.${r.origin}`)].filter(Boolean).join(" · ")}</span>}
        {!hideTicket && r.ticketNumber != null && <span className="mt-1 block truncate text-sm text-ax-muted">#{r.ticketNumber} {r.ticketSubject}</span>}
        {r.status === "failed" && <span className="mt-1 block text-sm text-ax-danger">{failure(r.error)}</span>}
        {r.status === "running" && r.kind === "process" && r.waitingOn?.map((w, i) => <WaitLine key={i} w={w} />)}
        {r.status === "running" && r.kind !== "process" && !!r.waitingOn?.length && (
          <span className="mt-1 block text-sm text-ax-muted">{t("waitingOn", { list: format.list([...new Set(r.waitingOn.map((w) => w.name ?? t(`kind.${w.kind}`)))]) })}</span>
        )}
      </Link>
    </li>
  );
}

/** Etapa atual do caso: com quem está, há quanto tempo e se passou do prazo. */
function WaitLine({ w }: { w: Waiting }) {
  const t = useTranslations("flow.runs");
  const tr = useTranslations("app.roles");
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const due = w.dueAt ? new Date(w.dueAt) : null;
  const owner = w.external ? t("requester") : w.owner ?? (w.role ? tr(w.role) : null);
  return (
    <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm"><CircleDot aria-hidden className="size-3.5 text-ax-info" /><span>{w.name ?? t(`kind.${w.kind}`)}</span>{w.child != null && <span className="text-ax-muted">{t("inCase", { n: w.child })}</span>}
      <span className="text-ax-muted">{[owner && t("with", { name: owner }), t("since", { when: format.relativeTime(new Date(w.since), now) })].filter(Boolean).join(" · ")}</span>
      {due && <span className={due < now ? "rounded-full bg-ax-danger/15 px-2 py-0.5 text-xs font-medium text-ax-danger" : "text-xs text-ax-muted"}>{t(due < now ? "lateFor" : "dueIn", { when: format.relativeTime(due, now) })}</span>}</span>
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
        {r.parent && <Fact label={t("parent")}><Link className="text-ax-accent hover:underline" href={`/flows/runs/${r.parent.id}`}>{caseName(r.parent)}</Link><span className="block text-xs text-ax-muted">{r.parent.flowName}</span></Fact>}
        {(r.kind === "automation" || r.ticketId) && <Fact label={t("ticket")}>{r.ticketId ? <Link className="text-ax-accent hover:underline" href={`/tickets/${r.ticketId}`}>#{r.ticketNumber} {r.ticketSubject}</Link> : "—"}</Fact>}
        {r.record && <Fact label={t("record")}><Link className="text-ax-accent hover:underline" href={`/forms/records/${r.record.id}`}>#{r.record.number} {r.record.title}</Link></Fact>}
        {r.origin !== "team" ? <Requester r={r} onError={(e) => push("error", errorText(e))} /> : <Fact label={t("startedBy")}>{r.startedBy ? t("person", { name: r.startedBy }) : trigger(r.triggerType)}</Fact>}
        <Fact label={t("version")}><Link className="hover:text-ax-accent" href={`${flowBase(r.kind)}/${r.flowId}`}>{t("versionN", { n: r.version })}</Link></Fact>
        <Fact label={t("started")}>{format.dateTime(new Date(r.startedAt), { dateStyle: "short", timeStyle: "medium" })}{r.finishedAt && <span className="text-ax-muted"> · {t("took", { time: took(r.startedAt, r.finishedAt) })}</span>}</Fact>
      </dl>
      <section className={`${card} mb-6 p-3`}><FlowDiagram xml={r.xml} marks={marks} trail={r.trail} label={r.flowName} /><TrailLegend open={r.trail.now.length > 0} /></section>
      {r.status === "failed" && <p role="alert" className="mb-6 rounded-ax border border-ax-danger/40 bg-ax-danger/10 px-4 py-3 text-sm">{failure(r.error)}</p>}
      {r.status === "running" && r.jobs.length > 0 && (
        <section className="mb-6"><h2 className="mb-3 font-semibold">{t("now")}</h2>
          <ul className={`${card} divide-y divide-ax-border`}>{r.jobs.map((j) => <JobItem key={j.id} j={j} child={r.children.find((c) => c.jobId === j.id && c.status !== "cancelled")} ticketId={r.ticketId} process={r.kind === "process"} />)}</ul></section>
      )}
      {r.children.length > 0 && <section className="mb-6"><h2 className="mb-3 font-semibold">{t("children")}</h2>
        <ul className={`${card} divide-y divide-ax-border`}>{r.children.map((c) => <li key={c.id}><Link href={`/flows/runs/${c.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3.5 text-sm transition-colors hover:bg-ax-surface-2"><span className="font-medium">{caseName(c)}</span><RunStatusPill s={c.status} />
          <span className="text-ax-muted">{c.flowName}</span><span className="ml-auto text-xs text-ax-muted">{c.finishedAt ? t("took", { time: took(c.startedAt, c.finishedAt) }) : format.dateTime(new Date(c.startedAt), { dateStyle: "short", timeStyle: "short" })}</span></Link></li>)}</ul></section>}
      {r.record?.changes && Object.keys(r.record.changes).length > 0 && <section className="mb-6"><h2 className="mb-3 font-semibold">{t("changes")}</h2><div className={`${card} p-5`}><ChangesView fields={r.fields} changes={r.record.changes} currency={r.currency} /></div></section>}
      {r.fields.length > 0 && <section className="mb-6"><h2 className="mb-3 font-semibold">{t("data")}</h2><div className={`${card} p-5`}><DataView fields={r.fields} data={r.data} currency={r.currency} /></div></section>}
      <h2 className="mb-3 font-semibold">{t("timeline")}</h2>
      <ol className={`${card} p-5`}>{r.steps.map((s, i) => <StepItem key={s.id} s={s} last={i === r.steps.length - 1} />)}</ol>
      <Toasts toasts={toasts} />
    </Page>
  );
}

const caseName = (c: CaseLink) => `${c.number != null ? `#${c.number} ` : ""}${c.title ?? c.flowName}`;

/** Quem pediu de fora e, se veio do link, a forma de dar um novo endereço de acompanhamento. */
function Requester({ r, onError }: { r: Run; onError: (e: unknown) => void }) {
  const t = useTranslations("flow.runs");
  const me = useMe();
  const locale = useLocale();
  const [url, setUrl] = useState<string | null>(null);
  async function renew() {
    if (!confirm(t("newTrackConfirm"))) return;
    try { setUrl(`${location.origin}/${locale}/track/${(await api.post<{ token: string }>(`flows/instances/${r.id}/tracking`, {})).token}`); } catch (e) { onError(e); }
  }
  return <><Fact label={t("startedBy")}>
    {r.startedBy}{r.requesterCompany && ` · ${r.requesterCompany}`}
    <span className="block text-xs text-ax-muted">{[r.requesterEmail, r.origin !== "team" && t(`origin.${r.origin}`)].filter(Boolean).join(" · ")}</span>
    {r.origin === "link" && canSeeInsights(me.role) && !me.support && !url && <button type="button" className="mt-1 text-xs text-ax-accent hover:underline" onClick={renew}>{t("newTrack")}</button>}
  </Fact>
    {url && <div className="order-last col-span-full"><Fact label={t("newTrackReady")}><CopyLine value={url} /></Fact></div>}
  </>;
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="min-w-0"><dt className="text-xs text-ax-muted">{label}</dt><dd className="mt-0.5 break-words">{children}</dd></div>;
}

function JobItem({ j, child, ticketId, process }: { j: RunJob; child?: CaseLink; ticketId: string | null; process: boolean }) {
  const t = useTranslations("flow.runs");
  const tr = useTranslations("app.roles");
  const failure = useFailure();
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const at = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "short", timeStyle: "short" });
  const owner = j.external ? t("requester") : j.assigneeName ?? (j.assigneeRole ? tr(j.assigneeRole) : null);
  return (
    <li className="px-5 py-3.5 text-sm">
      <p className="flex flex-wrap items-center gap-x-3"><span className="font-medium">{j.nodeName ?? t(`kind.${j.kind}`)}</span><span className="text-ax-muted">{t(`kind.${j.kind}`)}</span></p>
      {(owner || process) && <p className="mt-1 text-ax-muted">{[owner && t("with", { name: owner }), process && t("since", { when: format.relativeTime(new Date(j.createdAt), now) })].filter(Boolean).join(" · ")}</p>}
      {j.dueAt && <p className={`mt-1 ${j.overdueAt ? "text-ax-danger" : "text-ax-muted"}`}>{t(j.overdueAt ? "overdueSince" : "dueAt", { when: at(j.dueAt) })}</p>}
      {(j.kind === "timer" || j.kind === "message") && j.runAfter && <p className="mt-1 text-ax-muted">{t("until", { when: at(j.runAfter) })}</p>}
      {j.kind === "action" && j.error && j.runAfter && <p className="mt-1 text-ax-warning">{t("retrying", { reason: failure(j.error), when: at(j.runAfter) })}</p>}
      {j.kind === "task" && process && <Link href={`/flows/tasks/${j.id}`} className="mt-1 inline-block text-ax-accent hover:underline">{t("openTask")}</Link>}
      {child && <Link href={`/flows/runs/${child.id}`} className="mt-1 inline-block text-ax-accent hover:underline">{t("openCase", { name: caseName(child) })}</Link>}
      {j.kind === "approval" && ticketId && <Link href={`/tickets/${ticketId}`} className="mt-1 inline-block text-ax-accent hover:underline">{t("decideOnTicket")}</Link>}
    </li>
  );
}

const STEP: Record<RunStep["event"], { icon: LucideIcon; tone: string }> = {
  entered: { icon: CircleDot, tone: "text-ax-info" }, completed: { icon: CircleCheck, tone: "text-ax-success" }, failed: { icon: CircleX, tone: "text-ax-danger" },
  retried: { icon: RotateCcw, tone: "text-ax-warning" }, reassigned: { icon: UserRoundPlus, tone: "text-ax-info" }, overdue: { icon: Clock3, tone: "text-ax-warning" }, cancelled: { icon: Ban, tone: "text-ax-muted" },
};
const NODES = ["startEvent", "endEvent", "serviceTask", "userTask", "exclusiveGateway", "parallelGateway", "timerEvent", "messageEvent", "callActivity"] as const;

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
    if (d.message) lines.push(t("toldRequester"));
    if (typeof d.recipients === "number" && !(d.message && !d.recipients)) lines.push(t("notified", { n: d.recipients }));
    if (d.recordId) lines.push(t(d.event === "updated" ? "recordUpdated" : "recordCreated", { n: Number(d.number) }));
    if (d.messageId && !d.decision) lines.push(t("commented"));
    if (typeof d.status === "number") lines.push(t("delivered", { endpoint: str("endpoint"), status: d.status }));
    const decision = str("decision");
    if (["approved", "rejected", "expired", "no_change"].includes(decision)) lines.push(t(`decision.${decision as "approved"}`));
    if (s.nodeType === "callActivity") lines.push(t(str("label") ? "childEndedAs" : "childEnded", { n: Number(d.number), name: str("label") }));
    else if (str("outcome") && str("outcome") !== "done") lines.push(t("outcome", { value: str("label") || str("outcome") }));
  }
  if (d.external) lines.push(t("byRequester")); else if (s.actorName) lines.push(t("by", { name: s.actorName }));
  return <>
    {lines.length > 0 && <p className="mt-0.5 text-ax-muted">{lines.join(" · ")}</p>}
    {(str("comment") || str("reason")) && <p className="mt-1 whitespace-pre-wrap rounded-ax-sm bg-ax-bg px-3 py-2">{str("comment") || str("reason")}</p>}
  </>;
}
