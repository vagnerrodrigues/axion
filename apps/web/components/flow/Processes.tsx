"use client";

import { ArrowLeft, ClipboardPen, Plus, Workflow } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { useMe } from "@/components/desk/AppShell";
import { btn, card, ghostBtn, input, Page } from "@/components/desk/ui";
import { Toasts, useToasts } from "@/components/desk/ticket/parts";
import { EmptyState } from "@/components/ui/primitives";
import { Link, useRouter } from "@/i18n/navigation";
import { ApiError } from "@/lib/desk/api";
import { canManageFlows, flowApi, type FlowRow, type StartForm, type TaskDetail } from "@/lib/flow";
import { PublicLink } from "./AccessPanel";
import { FlowDiagram, trailMarks, TrailLegend } from "./FlowDiagram";
import { FlowItem, TemplatePicker } from "./FlowList";
import { Pending, Shell, useActionError, useResource } from "./common";
import { Reassign } from "./Reassign";
import { ChangesView, DataView, FormFields, useForm } from "./form/FormFields";

/** Processos da organização: a equipe inicia; a gestão também desenha. */
export function ProcessesPage() {
  const t = useTranslations("flow.process");
  const me = useMe();
  const manage = canManageFlows(me.role) && !me.support;
  const { data: all, error } = useResource<FlowRow[]>("flows?kind=process", 30_000);
  const data = all?.filter((f) => !f.formId); // aprovação de formulário mora em Formulários
  const [creating, setCreating] = useState(false);
  const active = data?.filter((f) => f.status === "active") ?? [];
  return (
    <Shell actions={manage && !creating && <button type="button" className={`${btn} inline-flex items-center gap-2`} onClick={() => setCreating(true)}><Plus aria-hidden className="size-4" />{t("new")}</button>}>
      {creating && <TemplatePicker kind="process" onClose={() => setCreating(false)} />}
      {!data ? <Pending error={error} /> : !data.length || (!manage && !active.length) ? !creating && <div className={card}><EmptyState icon={Workflow} title={t("empty")} body={t(manage ? "emptyManager" : "emptyStaff")} /></div> : <>
        {active.length > 0 && !me.support && (
          <section className="mb-8"><h2 className="mb-3 font-semibold">{t("startOne")}</h2>
            <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{active.map((f) => (
              <li key={f.id} className={`${card} flex flex-col p-5 text-sm`}><h3 className="font-medium">{f.name}</h3>
                <p className="mb-4 mt-1 line-clamp-3 flex-1 text-ax-muted">{f.description}</p>
                <div className="flex flex-wrap gap-2"><Link href={`/processes/${f.id}/start`} className={`${btn} inline-flex items-center gap-2`}><ClipboardPen aria-hidden className="size-4" />{t("start")}</Link>{manage && <PublicLink flowId={f.id} linkKey={f.linkKey} />}</div></li>
            ))}</ul></section>
        )}
        {manage && <section><h2 className="mb-3 font-semibold">{t("manage")}</h2><ul className="grid gap-3">{data.map((f) => <FlowItem key={f.id} f={f} />)}</ul></section>}
      </>}
    </Shell>
  );
}

const Back = ({ href, children }: { href: string; children: ReactNode }) => <Link href={href} className="-mt-3 mb-5 inline-flex items-center gap-1.5 text-sm text-ax-muted hover:text-ax-text"><ArrowLeft aria-hidden className="size-4" />{children}</Link>;

export function StartPage({ id }: { id: string }) {
  const t = useTranslations("flow.process");
  const { data, error } = useResource<StartForm>(`flows/${id}/start`);
  if (!data) return <Page title={t("title")}>{error === "flow_not_active" ? <p className="text-sm text-ax-muted">{t("notActive")}</p> : <Pending error={error} />}</Page>;
  return <StartBody p={data} />;
}

function StartBody({ p }: { p: StartForm }) {
  const t = useTranslations("flow.process");
  const me = useMe();
  const router = useRouter();
  const errorText = useActionError();
  const { toasts, push } = useToasts();
  const form = useForm(p.form, {});
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true);
    try { router.push(`/flows/runs/${(await flowApi.start(p.id, form.value)).instanceId}`); }
    catch (err) { push("error", form.fail(err) ? t("checkFields") : errorText(err)); setBusy(false); }
  }
  return (
    <Page title={p.name}>
      <Back href="/processes">{t("back")}</Back>
      {p.description && <p className="mb-5 max-w-3xl text-sm text-ax-muted">{p.description}</p>}
      <form noValidate onSubmit={submit} className={`${card} max-w-3xl p-5 sm:p-6`}>
        {p.form.length ? <FormFields fields={p.form} value={form.value} set={form.set} errors={form.errors} currency={p.currency} /> : <p className="text-sm text-ax-muted">{t("noForm")}</p>}
        <div className="mt-6 flex items-center gap-3"><button type="submit" className={btn} disabled={busy || !!me.support}>{t("send")}</button><Link href="/processes" className={ghostBtn}>{t("cancel")}</Link></div>
      </form>
      <Toasts toasts={toasts} />
    </Page>
  );
}

export function TaskPage({ id }: { id: string }) {
  const t = useTranslations("flow.process");
  const { data, error, reload } = useResource<TaskDetail>(`flows/tasks/${id}`);
  if (!data) return <Page title={t("task")}>{error?.endsWith("not_found") ? <><Back href="/flows/tasks">{t("backTasks")}</Back><p className="text-sm text-ax-muted">{t("taskClosed")}</p></> : <Pending error={error} />}</Page>;
  return <TaskBody x={data} reload={reload} />;
}

function TaskBody({ x, reload }: { x: TaskDetail; reload: () => Promise<unknown> }) {
  const t = useTranslations("flow.process");
  const tt = useTranslations("flow.tasks");
  const tr = useTranslations("app.roles");
  const me = useMe();
  const router = useRouter();
  const format = useFormatter();
  const errorText = useActionError();
  const { toasts, push } = useToasts();
  const form = useForm(x.form, x.data);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const can = x.canComplete && !me.support;
  const when = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "short", timeStyle: "short" });
  // O que está no formulário para corrigir não se repete na coluna de leitura.
  const editing = new Set(x.form.map((f) => f.key));
  const rest = x.fields.filter((f) => !can || !editing.has(f.key));
  const box = useRef<HTMLTextAreaElement>(null);
  async function finish(outcome: string, needsComment = false) {
    if (needsComment && !comment.trim()) { push("error", errorText(new ApiError(422, "comment_required", null))); box.current?.focus(); return; }
    setBusy(true);
    try { await flowApi.complete(x.id, outcome, comment, x.form.length ? form.value : undefined); router.push("/flows/tasks"); }
    catch (e) { push("error", form.fail(e) ? t("checkFields") : errorText(e)); setBusy(false); }
  }
  return (
    <Page title={x.name ?? x.flowName}>
      <Back href="/flows/tasks">{t("backTasks")}</Back>
      {x.kind === "process" && <section className={`${card} mb-6 p-3`}><FlowDiagram xml={x.xml} trail={x.trail} marks={trailMarks(x.trail)} label={x.flowName} /><TrailLegend open={x.trail.now.length > 0} /></section>}
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <section className={`${card} p-5 sm:p-6`}>
          {x.external && <p className="mb-5 rounded-ax-sm border-l-2 border-ax-warning bg-ax-bg px-3 py-2 text-sm">{t("waitingRequester")}</p>}
          {x.instructions && <p className="mb-5 whitespace-pre-wrap text-sm">{x.instructions}</p>}
          {x.notes.length > 0 && <section aria-label={t("notes")} className="mb-5 grid gap-2">{x.notes.map((n) => (
            <div key={n.id} className="rounded-ax-sm border-l-2 border-ax-info bg-ax-bg px-3 py-2 text-sm"><p className="text-xs text-ax-muted">{[n.by, n.task, n.answer, when(n.at)].filter(Boolean).join(" · ")}</p><p className="mt-1 whitespace-pre-wrap">{n.comment}</p></div>))}</section>}
          {x.record?.change && <section className="mb-5 rounded-ax border border-ax-info/40 bg-ax-info/5 p-4"><h2 className="mb-3 text-sm font-semibold">{t("changeOf")} <Link className="text-ax-accent hover:underline" href={`/forms/records/${x.record.id}`}>#{x.record.number} {x.record.title}</Link></h2>
            {x.record.changes && Object.keys(x.record.changes).length > 0 ? <ChangesView fields={x.fields} changes={x.record.changes} currency={x.currency} /> : <p className="text-sm text-ax-muted">{t("noChanges")}</p>}</section>}
          {can && x.shared && !x.external && <p className="mb-5 rounded-ax-sm border-l-2 border-ax-warning bg-ax-bg px-3 py-2 text-sm">{t("sharedStep")}</p>}
          {can ? (
            <form noValidate onSubmit={(e) => e.preventDefault()} className="grid gap-5">
              {x.form.length > 0 && <FormFields fields={x.form} value={form.value} set={form.set} errors={form.errors} currency={x.currency} />}
              <label className="grid gap-1.5 text-sm"><span className="font-medium">{tt("comment")}</span><textarea ref={box} className={`${input} min-h-20`} value={comment} onChange={(e) => setComment(e.target.value)} maxLength={2000} />
                {x.origin !== "team" && !x.external && !x.shared && !!x.outcomes && <span className="text-xs text-ax-muted">{t("requesterReads")}</span>}</label>
              <div className="flex flex-wrap gap-2">{(x.outcomes ?? [{ key: "done", label: tt("done") }]).map((o, i) => <button key={o.key} type="button" className={i ? ghostBtn : btn} disabled={busy} onClick={() => finish(o.key, "commentRequired" in o && !!o.commentRequired)}>{o.label}</button>)}</div>
            </form>
          ) : <p className="text-sm text-ax-muted">{tt(x.ownRequest ? "ownRequest" : "notYours")}</p>}
        </section>
        <div className="grid gap-4">
        <aside className={`${card} p-5`}>
          <h2 className="font-semibold">{x.caseNumber != null ? `#${x.caseNumber} ${x.caseTitle}` : x.flowName}</h2>
          <p className="mt-1 text-xs text-ax-muted">{[x.flowName, x.startedBy, when(x.startedAt)].filter(Boolean).join(" · ")}</p>
          <p className="mt-1 text-xs text-ax-muted">{t("with", { name: x.external ? t("requester") : x.assigneeName ?? (x.assigneeRole ? tr(x.assigneeRole) : "—") })}{x.dueAt && ` · ${t("due", { when: when(x.dueAt) })}`}</p>
          {x.ticketId && <Link href={`/tickets/${x.ticketId}`} className="mt-2 block truncate text-sm text-ax-accent hover:underline">#{x.ticketNumber} {x.ticketSubject}</Link>}
          {rest.length > 0 && <div className="mt-4 border-t border-ax-border pt-4"><DataView fields={rest} data={x.data} currency={x.currency} /></div>}
          <Link href={`/flows/runs/${x.instanceId}`} className="mt-4 inline-block text-sm text-ax-accent hover:underline">{t("seeCase")}</Link>
        </aside>
        {x.canReassign && !me.support && <Reassign x={x} onDone={async (left) => { push("success", tt(left ? "reassigned" : "taken")); if (left) router.push("/flows/tasks"); else await reload(); }} onError={(e) => push("error", errorText(e))} />}
        </div>
      </div>
      <Toasts toasts={toasts} />
    </Page>
  );
}
