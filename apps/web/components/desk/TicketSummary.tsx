"use client";

import { ArrowLeft, Copy, Printer } from "lucide-react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "@/i18n/navigation";
import { copyText } from "@/lib/copy";
import { api, type HistoryEvent, type TicketDetail, type TicketStatusTime } from "@/lib/desk/api";
import { formatTotal } from "@/lib/desk/duration";
import { countMessages, countReopenings, deadline, handlers, isFinished } from "@/lib/desk/summary";
import { statusTone, Toasts, useToasts } from "./ticket/parts";
import { useEventText } from "./ticket/Tabs";
import { totals } from "./ticket/TimeEntries";
import { card, Empty, ghostBtn } from "./ui";

/** Conversa e apontamentos já têm seção própria no resumo: não repetem na linha do tempo. */
const OWN_SECTION = ["ticket.message_added", "ticket.attachment_uploaded", "time_entry.created"];
const HISTORY_LIMIT = 200;

interface Data { ticket: TicketDetail; events: HistoryEvent[]; time: TicketStatusTime; assignee: string | null }

/** Relatório de um chamado numa página só: para ler, imprimir em PDF ou mandar ao cliente. */
export function TicketSummary({ id }: { id: string }) {
  const t = useTranslations("desk.report");
  const [data, setData] = useState<Data | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    Promise.all([
      api.get<TicketDetail>(`tickets/${id}`), api.get<HistoryEvent[]>(`tickets/${id}/history`), api.get<TicketStatusTime>(`tickets/${id}/status-time`),
      api.get<{ identityId: string; name: string }[]>("people").catch(() => []),
    ]).then(([ticket, events, time, people]) => {
      if (alive) setData({ ticket, events, time, assignee: people.find((p) => p.identityId === ticket.assigneeId)?.name ?? null });
    }, () => alive && setFailed(true));
    return () => { alive = false; };
  }, [id]);

  return (
    <main className="mx-auto max-w-4xl px-4 py-6 md:px-8 lg:py-8 print:max-w-none print:p-0">
      <Link href={`/tickets/${id}`} className="mb-4 inline-flex items-center gap-2 text-sm text-ax-muted hover:text-ax-text print:hidden">
        <ArrowLeft aria-hidden className="size-4" />{t("back")}
      </Link>
      {failed ? <Empty>{t("error")}</Empty> : !data ? <Empty>{t("loading")}</Empty> : <Report {...data} />}
    </main>
  );
}

function Report({ ticket, events, time, assignee }: Data) {
  const t = useTranslations("desk.report");
  const ts = useTranslations("desk.status");
  const tp = useTranslations("desk.priority");
  const tt = useTranslations("desk.ticket.types");
  const tc = useTranslations("desk.workspace.details.channels");
  const format = useFormatter();
  const event = useEventText();
  const now = useNow().getTime();
  const { toasts, push } = useToasts();
  const [conversation, setConversation] = useState(false);

  const when = (s: string) => format.dateTime(new Date(s), { dateStyle: "short", timeStyle: "short" });
  const since = (end: string | null) => formatTotal(Math.round(((end ? Date.parse(end) : now) - Date.parse(ticket.createdAt)) / 60_000));
  const finished = isFinished(ticket.status);
  const business = time.hasCalendar;
  const statuses = time.statuses.filter((s) => !isFinished(s.status));
  const max = Math.max(1, ...statuses.map((s) => (business ? s.businessMinutes : s.minutes)));
  const owners = handlers(time.spans, business);
  const count = countMessages(ticket.messages);
  const hours = totals(ticket.timeEntries);
  const kind = ticket.typeName ?? tt(ticket.type as "incident");
  const channel = tc.has(ticket.channel as "portal") ? tc(ticket.channel as "portal") : ticket.channel;
  const files = ticket.messages.flatMap((m) => m.attachments ?? []);
  const lastPublic = ticket.messages.filter((m) => m.visibility === "public").at(-1);
  const timeline = events.filter((e) => !OWN_SECTION.includes(e.action)).toReversed();

  const first = deadline(ticket.firstResponseDueAt, ticket.firstRespondedAt, ticket.firstResponseBreached, now);
  const solution = deadline(ticket.resolutionDueAt, ticket.resolvedAt, ticket.resolutionBreached, now);
  const sla = (state: typeof first) => (state === "none" ? t("noTarget") : t(state));
  const slaTone = (state: typeof first) => (state === "late" ? "text-ax-danger" : state === "onTime" ? "text-ax-success" : "");

  /** Só o que o cliente pode ver: sem nota interna nem horas por pessoa. */
  const clientText = () => {
    const waiting = time.statuses.find((s) => s.status === "pending_customer");
    const line = (k: "status" | "priority" | "client" | "requester" | "assignee" | "opened" | "resolved" | "duration" | "waiting" | "hours", value?: string | null) => (value ? t(`text.${k}`, { value }) : null);
    return [
      t("text.title", { number: ticket.number, subject: ticket.subject }),
      line("status", ts(ticket.status)), line("priority", tp(ticket.priority)), line("client", ticket.client?.name), line("requester", ticket.contact?.name),
      line("assignee", assignee), line("opened", when(ticket.createdAt)), line("resolved", ticket.resolvedAt && when(ticket.resolvedAt)),
      line("duration", since(ticket.resolvedAt)), line("waiting", waiting && formatTotal(business ? waiting.businessMinutes : waiting.minutes)),
      line("hours", hours.total ? formatTotal(hours.total) : null),
      lastPublic && `\n${t("text.last", { who: lastPublic.authorName ?? "—", at: when(lastPublic.createdAt) })}\n${lastPublic.body}`,
    ].filter(Boolean).join("\n");
  };
  const copy = () => copyText(clientText()).then((ok) => push(ok ? "success" : "error", t(ok ? "copied" : "copyError")));

  const figures: { label: string; value: string; hint: string; tone?: string }[] = [
    { label: t("duration"), value: since(ticket.resolvedAt), hint: t(finished ? "done" : "open") },
    { label: t("firstResponse"), value: ticket.firstRespondedAt ? since(ticket.firstRespondedAt) : "—", hint: sla(first), tone: slaTone(first) },
    { label: t("solution"), value: sla(solution), hint: ticket.resolutionDueAt ? t("due", { at: when(ticket.resolutionDueAt) }) : "", tone: slaTone(solution) },
    { label: t("hours"), value: formatTotal(hours.total), hint: t("billable", { time: formatTotal(hours.billable) }) },
    { label: t("messages"), value: String(ticket.messages.length), hint: t("messagesDetail", count) },
    { label: t("reopenings"), value: String(countReopenings(events)), hint: "" },
  ];
  const info: [string, ReactNode][] = [
    [t("status"), ts(ticket.status)], [t("priority"), tp(ticket.priority)], [t("client"), ticket.client?.name], [t("requester"), ticket.contact?.name],
    [t("assignee"), assignee ?? t("noAssignee")], [t("team"), ticket.team?.name], [t("type"), kind], [t("category"), ticket.category?.name],
    [t("contract"), ticket.contract && `${ticket.contract.code} · ${ticket.contract.name}`], [t("channel"), channel],
    [t("opened"), when(ticket.createdAt)], [t("resolved"), ticket.resolvedAt && when(ticket.resolvedAt)],
    [t("approval"), ticket.approvals.length ? ticket.approvals.map((a) => a.approverName).join(", ") : null],
    [t("problems"), ticket.problems.length ? ticket.problems.map((p) => `#${p.number} ${p.title}`).join(", ") : null],
  ];

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs uppercase tracking-wider text-ax-subtle">{t("title")} · {t("generated", { at: when(new Date(now).toISOString()) })}</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">#{ticket.number} {ticket.subject}</h1>
        </div>
        <div className="flex flex-wrap gap-2 print:hidden">
          <button type="button" className={ghostBtn} onClick={copy} title={t("copyHint")}><Copy aria-hidden className="mr-2 inline size-4" />{t("copy")}</button>
          <button type="button" className={ghostBtn} onClick={() => window.print()}><Printer aria-hidden className="mr-2 inline size-4" />{t("print")}</button>
        </div>
      </header>

      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {figures.map((f) => (
          <div key={f.label} className={`${card} break-inside-avoid p-3`}>
            <dt className="text-xs text-ax-muted">{f.label}</dt>
            <dd className={`text-lg font-semibold tabular-nums ${f.tone ?? ""}`}>{f.value}</dd>
            <dd className="text-[11px] text-ax-subtle">{f.hint}</dd>
          </div>
        ))}
      </dl>

      <Section title={t("info")}>
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          {info.filter(([, v]) => v).map(([k, v]) => (
            <div key={k} className="grid grid-cols-[120px_minmax(0,1fr)] gap-2"><dt className="text-ax-muted">{k}</dt><dd className="break-words">{v}</dd></div>
          ))}
        </dl>
        {ticket.description && (
          <div className="mt-3 border-t border-ax-border pt-3 text-sm">
            <h3 className="text-xs text-ax-muted">{t("description")}</h3><p className="mt-1 whitespace-pre-wrap break-words">{ticket.description}</p>
          </div>
        )}
      </Section>

      <div className="grid gap-4 md:grid-cols-[3fr_2fr] print:grid-cols-[3fr_2fr]">
        <Section title={t("statusTime")}>
          <ul className="space-y-2.5 text-sm">
            {statuses.map((s) => (
              <li key={s.status}>
                <div className="flex justify-between gap-3">
                  <span className="flex items-center gap-2"><span aria-hidden className={`size-2 rounded-full ${statusTone(s.status).dot}`} />{ts(s.status)}</span>
                  <span className="tabular-nums"><b className="font-semibold">{formatTotal(business ? s.businessMinutes : s.minutes)}</b>
                    {business && <span className="ml-1 text-xs text-ax-muted">({formatTotal(s.minutes)})</span>}</span>
                </div>
                <div aria-hidden className="mt-1 h-1.5 rounded-full bg-ax-surface-3"><div className="h-full rounded-full bg-ax-accent" style={{ width: `${((business ? s.businessMinutes : s.minutes) / max) * 100}%` }} /></div>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-[11px] text-ax-subtle">{t(business ? "business" : "elapsed")}</p>
        </Section>
        <Section title={t("handlers")}>
          <ul className="space-y-1.5 text-sm">
            {owners.map((o) => (
              <li key={o.name ?? ""} className="flex justify-between gap-3"><span className={o.name ? "" : "text-ax-muted"}>{o.name ?? t("noAssignee")}</span><b className="font-semibold tabular-nums">{formatTotal(o.minutes)}</b></li>
            ))}
          </ul>
        </Section>
      </div>

      <Section title={t("work")}>
        {ticket.timeEntries.length === 0 ? <p className="text-sm text-ax-muted">{t("noWork")}</p> : (
          <ul className="divide-y divide-ax-border text-sm">
            {ticket.timeEntries.map((e) => (
              <li key={e.id} className="flex break-inside-avoid gap-3 py-1.5">
                <span className="w-20 flex-none tabular-nums text-ax-muted">{format.dateTime(new Date(`${e.workDate}T12:00:00`), { dateStyle: "short" })}</span>
                <span className="min-w-0 flex-1 break-words"><b className="font-medium">{e.authorName ?? "—"}</b>{e.description && <span className="text-ax-muted"> · {e.description}</span>}</span>
                <span className="flex-none tabular-nums">{formatTotal(e.minutes)}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {ticket.messages.length > 0 && (
        <Section title={t(conversation ? "conversation" : "lastMessage")} action={
          <label className="flex items-center gap-2 text-xs text-ax-muted print:hidden">
            <input type="checkbox" checked={conversation} onChange={(e) => setConversation(e.target.checked)} />{t("showConversation")}
          </label>}>
          <ul className="space-y-3 text-sm">
            {(conversation ? ticket.messages : lastPublic ? [lastPublic] : []).map((m) => (
              <li key={m.id} className="break-inside-avoid">
                <p className="text-xs text-ax-muted"><b className="font-semibold text-ax-text">{m.authorName ?? "—"}</b> · {when(m.createdAt)}
                  {m.visibility === "internal" && <span className="ml-2 font-semibold uppercase text-ax-warning">{t("internal")}</span>}</p>
                <p className="mt-0.5 whitespace-pre-wrap break-words">{m.body}</p>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {files.length > 0 && (
        <Section title={`${t("attachments")} (${files.length})`}>
          <ul className="space-y-1 text-sm">
            {files.map((f) => <li key={f.id}><a className="break-all hover:text-ax-accent" href={api.url(`tickets/${ticket.id}/attachments/${f.id}`)}>{f.fileName}</a></li>)}
          </ul>
        </Section>
      )}

      <Section title={t("timeline")}>
        <ol className="space-y-2 text-sm">
          {timeline.map((e) => {
            const detail = event.detail(e);
            return (
              <li key={e.id} className="flex break-inside-avoid gap-3">
                <time className="w-28 flex-none tabular-nums text-ax-muted">{when(e.createdAt)}</time>
                <span className="min-w-0 flex-1"><b className="font-medium">{event.actor(e)}</b> <span className="text-ax-muted">{event.action(e)}</span>{detail && <span className="block text-xs">{detail}</span>}</span>
              </li>
            );
          })}
        </ol>
        {events.length >= HISTORY_LIMIT && <p className="mt-2 text-[11px] text-ax-subtle">{t("truncated")}</p>}
      </Section>
      <Toasts toasts={toasts} />
    </div>
  );
}

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className={`${card} break-inside-avoid p-4`}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><h2 className="text-[15px] font-semibold">{title}</h2>{action}</div>
      {children}
    </section>
  );
}
