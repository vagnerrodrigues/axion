"use client";

import { ArrowLeft, Ban, CircleCheck, CircleDot, Hourglass, Inbox, MessageSquareText, Reply, type LucideIcon } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { btn, card, Empty, ghostBtn, input } from "@/components/desk/ui";
import { FlowDiagram, trailMarks, TrailLegend } from "@/components/flow/FlowDiagram";
import { DataView, FormFields, FormFiles, useForm, type FileStore } from "@/components/flow/form/FormFields";
import { Pill } from "@/components/itsm/common";
import { Skeleton } from "@/components/ui/primitives";
import { Link, useRouter } from "@/i18n/navigation";
import { ApiError } from "@/lib/desk/api";
import type { CaseData } from "@/lib/flow";
import { portalCase, portalRequests, type CaseEvent, type CaseNow, type CaseRow, type CaseSource, type CaseStatus, type CaseTask, type CaseView, type RequestForm } from "@/lib/requests";

export type { CaseRow, OpenProcess } from "@/lib/requests";

const TONE = { running: "info", waiting: "warn", completed: "ok", cancelled: "neutral" } as const;
export function CaseStatusPill({ s }: { s: CaseStatus }) { const t = useTranslations("requests.status"); return <Pill k={TONE[s]}>{t(s)}</Pill>; }

/** Erro dito a quem é de fora, sem termos internos. */
export function useRequestError() {
  const t = useTranslations("requests.errors");
  return (e: unknown) => {
    if (e instanceof ApiError && e.status === 429 && e.code !== "daily_limit") return t("slow_down");
    const c = e instanceof ApiError ? e.code : "";
    return t.has(c as "generic") ? t(c as "generic") : t("generic");
  };
}
/** Endereço errado, processo fechado ou falha de rede. */
export function Unavailable({ code }: { code: string }) {
  const t = useTranslations("requests.errors");
  return <Empty>{t(code === "module_disabled" || code === "flow_not_active" ? "flow_not_active" : code.startsWith("unknown") || code.endsWith("not_found") ? "not_found" : "load")}</Empty>;
}

export function CaseRows({ rows }: { rows: CaseRow[] }) {
  const t = useTranslations("requests");
  const format = useFormatter();
  return (
    <section className="mb-8" aria-label={t("mine")}>
      <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-ax-muted">{t("mine")} · {rows.length}</h2>
      <ul className={`${card} divide-y divide-ax-border`}>{rows.map((r) => (
        <li key={r.id}><Link href={`/portal/requests/${r.id}`} className="flex flex-wrap items-center gap-3 px-4 py-3 hover:bg-ax-surface-2">
          <span className="text-ax-muted">#{r.number}</span><span className="min-w-0 flex-1 truncate font-medium">{r.title}</span>
          <span className="hidden text-xs text-ax-muted sm:inline">{r.process === r.title ? "" : `${r.process} · `}{format.dateTime(new Date(r.startedAt), { dateStyle: "short" })}</span><CaseStatusPill s={r.status} /></Link></li>))}</ul>
    </section>
  );
}

/** Formulário de um pedido novo. `extra`: quem está pedindo, quando não há conta. */
export function RequestFormBody({ f, files, extra, send, cancel }: { f: RequestForm; files: Omit<FileStore, "fileUrl">; extra?: ReactNode; send: (data: CaseData, form: FormData) => Promise<void>; cancel?: ReactNode }) {
  const t = useTranslations("requests");
  const errorText = useRequestError();
  const form = useForm(f.form, {});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const store = useMemo<FileStore>(() => ({ ...files, fileUrl: () => "", draft: "locked" }), [files]);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const box = e.currentTarget;
    // Nome e e-mail são conferidos pelo navegador; o resto, pela API.
    if (!box.reportValidity()) return;
    setBusy(true); setError(null);
    try { await send(form.value, new FormData(box)); } catch (err) { setError(form.fail(err) ? t("checkFields") : errorText(err)); setBusy(false); }
  }
  return (
    <FormFiles value={store}>
      <form noValidate onSubmit={submit} className={`${card} grid gap-6 p-5 sm:p-6`}>
        {extra}
        {f.form.length > 0 && <FormFields fields={f.form} value={form.value} set={form.set} errors={form.errors} currency={f.currency} />}
        <div><p role="alert" className="mb-3 text-sm text-ax-danger empty:hidden">{error}</p>
          <div className="flex gap-3"><button type="submit" className={btn} disabled={busy}>{t(busy ? "sending" : "send")}</button>{cancel}</div></div>
      </form>
    </FormFiles>
  );
}

const back = "mb-4 inline-flex items-center gap-1.5 text-sm text-ax-muted hover:text-ax-text";
export function PortalStart({ id }: { id: string }) {
  const t = useTranslations("requests");
  const router = useRouter();
  const [state, setState] = useState<{ f?: RequestForm; error?: string }>({});
  useEffect(() => { let a = true; portalRequests.form(id).then((f) => a && setState({ f }), (e) => a && setState({ error: e instanceof ApiError ? e.code : "error" })); return () => { a = false; }; }, [id]);
  return (
    <div className="mx-auto max-w-3xl">
      <Link href="/portal/catalog" className={back}><ArrowLeft aria-hidden className="size-4" />{t("backCatalog")}</Link>
      {state.error ? <Unavailable code={state.error} /> : !state.f ? <Skeleton className="h-64 w-full rounded-ax-xl" /> : <>
        <h1 className="mb-2 text-2xl font-semibold tracking-tight">{state.f.name}</h1>
        {state.f.description && <p className="mb-5 whitespace-pre-wrap text-sm text-ax-muted">{state.f.description}</p>}
        <RequestFormBody f={state.f} files={portalRequests.files} send={async (data) => router.push(`/portal/requests/${(await portalRequests.start(id, data)).id}`)} cancel={<Link href="/portal/catalog" className={ghostBtn}>{t("cancel")}</Link>} />
      </>}
    </div>
  );
}

export function PortalCase({ id }: { id: string }) {
  const t = useTranslations("requests");
  const source = useMemo(() => portalCase(id), [id]);
  return <div className="mx-auto max-w-4xl"><Link href="/portal" className={back}><ArrowLeft aria-hidden className="size-4" />{t("backHome")}</Link><CaseScreen source={source} /></div>;
}

/** Acompanhamento de um pedido: situação, o que espera resposta, o que já aconteceu e o que foi enviado. */
export function CaseScreen({ source, banner }: { source: CaseSource; banner?: (c: CaseView) => ReactNode }) {
  const t = useTranslations("requests");
  const format = useFormatter();
  const [c, setC] = useState<CaseView | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let a = true;
    const go = () => source.get().then((r) => { if (a) { setC(r); setError(null); } }, (e) => a && setError(e instanceof ApiError ? e.code : "error"));
    void go();
    const timer = setInterval(() => { if (document.visibilityState === "visible") void go(); }, 20_000);
    return () => { a = false; clearInterval(timer); };
  }, [source]);
  if (!c) return error ? <Unavailable code={error} /> : <Skeleton className="h-64 w-full rounded-ax-xl" />;
  const when = (d: string) => format.dateTime(new Date(d), { dateStyle: "short", timeStyle: "short" });
  return (
    <FormFiles value={source}>
      {banner?.(c)}
      <header className="mb-6"><p className="text-sm text-ax-muted">{c.process}</p>
        <h1 className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-2xl font-semibold tracking-tight"><span className="min-w-0 break-words"><span className="text-ax-muted">#{c.number}</span> {c.title}</span><CaseStatusPill s={c.status} /></h1>
        <p className="mt-1 text-sm text-ax-muted">{t("sentAt", { when: when(c.startedAt) })}{c.current.length > 0 && ` · ${t("now", { list: format.list(c.current.map((x) => x.name)) })}`}</p></header>
      {c.tasks.map((x) => <TaskForm key={x.id} x={x} c={c} source={source} onDone={setC} />)}
      {c.map && <section className="mb-8"><h2 className="mb-3 font-semibold">{t("map")}</h2>
        <div className={`${card} p-3`}><FlowDiagram xml={c.map.xml} trail={c.map.trail} marks={trailMarks(c.map.trail)} label={t("mapLabel", { name: c.process })} /><TrailLegend requester open={c.map.trail.now.length > 0} /></div></section>}
      <div className="grid items-start gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <section><h2 className="mb-3 font-semibold">{t("progress")}</h2><ol className={`${card} p-5`}>{c.events.map((e, i) => <EventItem key={i} e={e} when={when(e.at)} currency={c.currency} last={i === c.events.length - 1 && !c.current.length} />)}
          {c.current.map((x, i) => <NowItem key={`${x.name}${x.since}`} x={x} since={when(x.since)} last={i === c.current.length - 1} />)}</ol></section>
        <section><h2 className="mb-3 font-semibold">{t("yourData")}</h2><div className={`${card} p-5`}><DataView fields={c.fields} data={c.data} currency={c.currency} /></div></section>
      </div>
    </FormFiles>
  );
}

const EVENT: Record<CaseEvent["kind"], { icon: LucideIcon; tone: string }> = {
  received: { icon: Inbox, tone: "text-ax-info" }, answered: { icon: Reply, tone: "text-ax-success" }, step: { icon: CircleDot, tone: "text-ax-info" }, message: { icon: MessageSquareText, tone: "text-ax-accent" },
  finished: { icon: CircleCheck, tone: "text-ax-success" }, cancelled: { icon: Ban, tone: "text-ax-muted" },
};
function EventItem({ e, when, currency, last }: { e: CaseEvent; when: string; currency: string; last: boolean }) {
  const t = useTranslations("requests.events");
  const E = EVENT[e.kind];
  return (
    <li className="flex gap-3"><span aria-hidden className="flex flex-col items-center"><E.icon className={`size-[18px] flex-none ${E.tone}`} />{!last && <span className="w-px flex-1 bg-ax-border" />}</span>
      <div className={`min-w-0 flex-1 text-sm ${last ? "" : "pb-5"}`}><p className="break-words font-medium">{e.kind === "message" ? e.title : e.kind === "step" ? t("step", { name: e.name ?? "" }) : e.kind === "finished" && e.name ? t("finishedAs", { name: e.name }) : e.kind === "answered" && e.name ? t("answeredTo", { name: e.name }) : t(e.kind)}</p>
        {e.answer && <p className="mt-0.5 break-words">{t("answer", { answer: e.answer })}</p>}
        {e.body && <p className={`mt-1 whitespace-pre-wrap break-words ${e.kind === "step" ? "border-l-2 border-ax-border pl-3" : ""}`}>{e.body}</p>}
        {e.fields && <div className="my-2 rounded-ax-sm border border-ax-border bg-ax-bg p-3"><DataView fields={e.fields} data={e.data ?? {}} currency={currency} /></div>}
        <p className="text-xs text-ax-muted">{e.by && `${t("by", { name: e.by })} · `}<time dateTime={e.at}>{when}</time></p></div></li>
  );
}
/** Etapa da equipe em andamento, no fim da linha do tempo. */
function NowItem({ x, since, last }: { x: CaseNow; since: string; last: boolean }) {
  const t = useTranslations("requests.events");
  const tr = useTranslations("app.roles");
  const who = x.who ?? (x.role && tr(x.role));
  return (
    <li className="flex gap-3"><span aria-hidden className="flex flex-col items-center"><Hourglass className="size-[18px] flex-none text-ax-accent" />{!last && <span className="w-px flex-1 bg-ax-border" />}</span>
      <div className={`min-w-0 flex-1 text-sm ${last ? "" : "pb-5"}`}><p className="break-words font-medium">{t("nowAt", { name: x.name })}</p>
        <p className="text-xs text-ax-muted">{who && `${t("with", { name: who })} · `}{t("since", { when: since })}</p></div></li>
  );
}

/** Etapa que voltou para quem pediu. */
function TaskForm({ x, c, source, onDone }: { x: CaseTask; c: CaseView; source: CaseSource; onDone: (c: CaseView) => void }) {
  const t = useTranslations("requests");
  const format = useFormatter();
  const errorText = useRequestError();
  const form = useForm(x.form, c.data);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function finish(outcome?: string, needs?: boolean) {
    if (needs && !comment.trim()) { setError(errorText(new ApiError(422, "comment_required", null))); return; }
    setBusy(true); setError(null);
    try { onDone(await source.answer(x.id, { outcome, comment: comment.trim() || undefined, data: x.form.length ? form.value : undefined })); }
    catch (e) { setError(form.fail(e) ? t("checkFields") : errorText(e)); setBusy(false); }
  }
  return (
    <section aria-label={x.name ?? t("yourTurn")} className={`${card} mb-8 border-l-4 border-l-ax-accent p-5 sm:p-6`}>
      <p className="text-xs font-semibold uppercase tracking-wider text-ax-accent">{t("yourTurn")}</p>
      <h2 className="mt-1 text-lg font-semibold">{x.name}</h2>
      {x.dueAt && <p className="mt-1 text-xs text-ax-muted">{t("due", { when: format.dateTime(new Date(x.dueAt), { dateStyle: "short", timeStyle: "short" }) })}</p>}
      {x.reason && <div className="mt-3 rounded-ax-sm border-l-2 border-ax-warning bg-ax-bg px-3 py-2 text-sm"><p className="text-xs text-ax-muted">{t("reason")}</p><p className="mt-1 whitespace-pre-wrap break-words">{x.reason}</p></div>}
      {x.instructions && <p className="mt-3 whitespace-pre-wrap text-sm">{x.instructions}</p>}
      <form noValidate className="mt-5 grid gap-5" onSubmit={(e) => { e.preventDefault(); if (!x.outcomes) void finish(); }}>
        {x.form.length > 0 && <FormFields fields={x.form} value={form.value} set={form.set} errors={form.errors} currency={c.currency} />}
        <label className="grid gap-1.5 text-sm"><span className="font-medium">{t("comment")}</span><textarea className={`${input} min-h-20`} value={comment} maxLength={2000} onChange={(e) => setComment(e.target.value)} /></label>
        <div><p role="alert" className="mb-3 text-sm text-ax-danger empty:hidden">{error}</p>
          <div className="flex flex-wrap gap-2">{x.outcomes ? x.outcomes.map((o, i) => <button key={o.key} type="button" className={i ? ghostBtn : btn} disabled={busy} onClick={() => finish(o.key, o.commentRequired)}>{o.label}</button>) : <button type="submit" className={btn} disabled={busy}>{t("answer")}</button>}</div></div>
      </form>
    </section>
  );
}
