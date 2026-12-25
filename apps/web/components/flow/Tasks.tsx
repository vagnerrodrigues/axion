"use client";

import { ArrowRight, ListTodo } from "lucide-react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { useMe } from "@/components/desk/AppShell";
import { btn, card, ghostBtn, input } from "@/components/desk/ui";
import { Segmented, Toasts, useToasts } from "@/components/desk/ticket/parts";
import { EmptyState } from "@/components/ui/primitives";
import { Link } from "@/i18n/navigation";
import { flowApi, type FlowTask } from "@/lib/flow";
import { Pending, Shell, useActionError, useResource } from "./common";

/** Tarefas que os fluxos entregaram a pessoas, a de prazo mais próximo primeiro. */
export function TasksPage() {
  const t = useTranslations("flow.tasks");
  const [scope, setScope] = useState<"mine" | "all" | "done">("mine");
  const [q, setQ] = useState("");
  const [flow, setFlow] = useState("");
  const [late, setLate] = useState(false);
  const now = useNow({ updateInterval: 60_000 });
  const { data, error, reload } = useResource<FlowTask[]>(`flows/tasks?scope=${scope}`, 20_000);
  const { toasts, push } = useToasts();
  const isLate = (x: FlowTask) => !!x.dueAt && new Date(x.dueAt) < now;
  const names = useMemo(() => [...new Map((data ?? []).map((x) => [x.flowId, x.flowName]))].sort((a, b) => a[1].localeCompare(b[1])), [data]);
  const overdue = scope === "done" ? 0 : (data ?? []).filter(isLate).length;
  const words = q.trim().toLowerCase();
  const rows = (data ?? []).filter((x) => (!flow || x.flowId === flow) && (!late || scope === "done" || isLate(x))
    && (!words || [x.name, x.flowName, x.caseTitle, x.ticketSubject, x.caseNumber && `#${x.caseNumber}`, x.ticketNumber && `#${x.ticketNumber}`, x.assigneeName].some((v) => String(v ?? "").toLowerCase().includes(words))));
  const change = (s: typeof scope) => { setScope(s); setLate(false); setFlow(""); };
  return (
    <Shell>
      <div className="mb-4 flex flex-wrap items-center gap-3"><Segmented value={scope} onChange={change} label={t("scope")} size="sm" options={[{ value: "mine", label: t("mine") }, { value: "all", label: t("all") }, { value: "done", label: t("doneByMe") }]} />
        <input type="search" className={`${input} w-full sm:w-80`} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("search")} aria-label={t("search")} />
        {names.length > 1 && <select className={`${input} w-full sm:w-auto`} aria-label={t("process")} value={flow} onChange={(e) => setFlow(e.target.value)}><option value="">{t("allProcesses")}</option>{names.map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select>}
        {(overdue > 0 || late) && <button type="button" aria-pressed={late} onClick={() => setLate(!late)} className={`rounded-full border px-3 py-1 text-sm ${late ? "border-ax-danger bg-ax-danger/15 text-ax-text" : "border-ax-danger/40 text-ax-danger hover:bg-ax-danger/10"}`}>{t("overdue", { n: overdue })}</button>}</div>
      {!data ? <Pending error={error} /> : !data.length ? <div className={card}><EmptyState icon={ListTodo} title={t(scope === "done" ? "emptyDone" : "empty")} body={t(scope === "done" ? "emptyDoneBody" : "emptyBody")} /></div> : !rows.length ? <p className="text-sm text-ax-muted">{t("noMatch")}</p> : (
        <ul className="grid gap-3">{rows.map((x) => <li key={x.id} className={`${card} p-5`}><TaskCard task={x} onDone={reload} notify={push} /></li>)}</ul>
      )}
      <Toasts toasts={toasts} />
    </Shell>
  );
}

/** Uma tarefa: instruções, prazo da etapa e a decisão. Também aparece dentro do chamado. */
export function TaskCard({ task, onDone, notify, inTicket }: { task: FlowTask; onDone: () => Promise<unknown>; notify: (tone: "success" | "error", text: string) => void; inTicket?: boolean }) {
  const t = useTranslations("flow.tasks");
  const tr = useTranslations("app.roles");
  const me = useMe();
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const errorText = useActionError();
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const due = task.dueAt ? new Date(task.dueAt) : null;
  const late = !!due && due < now;
  const options = task.outcomes ?? [{ key: "done", label: t("done") }];
  async function finish(key: string) {
    setBusy(true);
    try { await flowApi.complete(task.id, key, comment); notify("success", t("completed")); } catch (e) { notify("error", errorText(e)); }
    await onDone(); setBusy(false);
  }
  return (
    <article className="text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="font-medium">{task.name ?? task.flowName}</h3>
        {task.finishedAt ? <time dateTime={task.finishedAt} className="text-xs text-ax-muted">{format.dateTime(new Date(task.finishedAt), { dateStyle: "short", timeStyle: "short" })}</time> : due && <time dateTime={task.dueAt!} title={format.dateTime(due, { dateStyle: "short", timeStyle: "short" })} className={`text-xs ${late ? "font-medium text-ax-danger" : "text-ax-muted"}`}>{t(late ? "late" : "due", { when: format.relativeTime(due, now) })}</time>}
      </div>
      {task.caseNumber != null && <p className="mt-1 truncate">#{task.caseNumber} {task.caseTitle}</p>}
      {!inTicket && task.ticketId && <Link href={`/tickets/${task.ticketId}`} className="mt-1 block truncate text-ax-accent hover:underline">#{task.ticketNumber} {task.ticketSubject}</Link>}
      <p className="mt-1 text-xs text-ax-muted">{task.flowName} · {task.external ? t("requester") : task.assigneeName ?? (task.assigneeRole ? tr(task.assigneeRole) : "—")}</p>
      {task.instructions && <p className="mt-2 whitespace-pre-wrap">{task.instructions}</p>}
      {task.finishedAt ? <p className="mt-2">{task.answer && <span className="mr-3 rounded-full bg-ax-surface-2 px-2.5 py-1 text-xs">{task.answer}</span>}<Link href={`/flows/runs/${task.instanceId}`} className="text-ax-accent hover:underline">{t("seeCase")}</Link></p> : <>
      {/* Com formulário ou dados do caso, a decisão acontece na página da tarefa, com tudo à vista. */}
      {task.hasForm || task.kind === "process" ? <Link href={`/flows/tasks/${task.id}`} className={`${task.canComplete && !me.support ? btn : ghostBtn} mt-3 inline-flex items-center gap-2`}>{t(task.canComplete && !me.support ? "open" : "view")}<ArrowRight aria-hidden className="size-4" /></Link>
        : task.canComplete && !me.support ? (
        <div className="mt-3 grid gap-2">
          <textarea className={`${input} min-h-16`} value={comment} onChange={(e) => setComment(e.target.value)} maxLength={2000} placeholder={t("comment")} aria-label={t("comment")} />
          <div className="flex flex-wrap gap-2">{options.map((o, i) => <button key={o.key} type="button" className={i ? ghostBtn : btn} disabled={busy} onClick={() => finish(o.key)}>{o.label}</button>)}</div>
        </div>
      ) : <p className="mt-2 text-xs text-ax-muted">{t(task.ownRequest ? "ownRequest" : "notYours")}</p>}
      {task.kind === "automation" && !task.hasForm && task.canReassign && !me.support && <Link href={`/flows/tasks/${task.id}`} className="mt-2 inline-block text-xs text-ax-accent hover:underline">{t("reassign")}</Link>}</>}
    </article>
  );
}
