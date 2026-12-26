"use client";

import { Bot, CheckCircle2, Clock3, FileText, History, MessageSquare, Paperclip, PenLine, Plus, RefreshCw, ShieldCheck, Timer, Trash2, Users, Workflow } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Avatar, Card, EmptyState, PanelHeader } from "@/components/ui/primitives";
import { api, type HistoryEvent, type TicketDetail } from "@/lib/desk/api";
import { formatTotal } from "@/lib/desk/duration";
import { AttachmentList } from "./Attachments";
import { TimeEntries, totals } from "./TimeEntries";

/** Indicadores de horas do chamado + lista de apontamentos (mesma tabela time_entries). */
export function ActivityTab({ ticket, meId, canManage, readOnly, notify, onChanged }: {
  ticket: TicketDetail; meId: string; canManage: boolean; readOnly?: boolean;
  notify: (tone: "success" | "error", text: string) => void; onChanged: () => Promise<void>;
}) {
  const t = useTranslations("desk.workspace.activity");
  const s = totals(ticket.timeEntries, meId);
  const withMessage = ticket.timeEntries.filter((e) => e.messageId).length;
  const byPerson = [...ticket.timeEntries.reduce((m, e) => {
    const cur = m.get(e.identityId) ?? { name: e.authorName ?? "—", total: 0, billable: 0, count: 0 };
    cur.total += e.minutes; cur.billable += e.billable ? e.minutes : 0; cur.count += 1;
    return m.set(e.identityId, cur);
  }, new Map<string, { name: string; total: number; billable: number; count: number }>())].sort((a, b) => b[1].total - a[1].total);

  const stats = [
    { label: t("total"), value: formatTotal(s.total), accent: true },
    { label: t("billable"), value: formatTotal(s.billable) },
    { label: t("nonBillable"), value: formatTotal(s.nonBillable) },
    { label: t("interactions"), value: String(withMessage), hint: t("interactionsHint", { n: ticket.timeEntries.length }) },
  ];
  return (
    <div className="mx-auto max-w-[1100px] space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {stats.map((x) => (
          <Card as="div" key={x.label} className={`p-4 ${x.accent ? "border-ax-accent/50 bg-gradient-to-br from-ax-accent to-ax-accent-2 text-ax-accent-contrast shadow-ax-accent" : ""}`}>
            <p className="text-xl font-semibold tabular-nums tracking-tight">{x.value}</p>
            <p className={`mt-0.5 text-xs ${x.accent ? "text-ax-accent-contrast/80" : "text-ax-muted"}`}>{x.label}</p>
            {x.hint && <p className="mt-1 text-[11px] text-ax-subtle">{x.hint}</p>}
          </Card>
        ))}
      </div>
      <Card className="p-5" aria-label={t("byPerson")}>
        <PanelHeader icon={Users} title={t("byPerson")} />
        {byPerson.length === 0 ? <p className="mt-3 text-sm text-ax-muted">{t("empty")}</p> : (
          <ul className="mt-3 space-y-3">
            {byPerson.map(([id, p]) => (
              <li key={id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 sm:grid-cols-[minmax(160px,220px)_minmax(0,1fr)_auto]">
                <span className="flex min-w-0 items-center gap-2.5 text-sm font-medium"><Avatar name={p.name} size={26} /><span className="truncate">{id === meId ? t("you") : p.name}</span></span>
                <div className="col-span-2 row-start-2 flex h-2 overflow-hidden rounded-full bg-ax-surface-3 sm:col-span-1 sm:row-start-auto" aria-hidden>
                  <span className="h-full bg-ax-accent" style={{ width: `${s.total ? (p.billable / s.total) * 100 : 0}%` }} />
                  <span className="h-full bg-ax-subtle" style={{ width: `${s.total ? ((p.total - p.billable) / s.total) * 100 : 0}%` }} />
                </div>
                <span className="text-right text-sm tabular-nums">
                  <b className="font-semibold">{formatTotal(p.total)}</b>
                  <span className="ml-2 text-xs text-ax-muted">{t("personDetail", { billable: formatTotal(p.billable), n: p.count })}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <TimeEntries ticketId={ticket.id} entries={ticket.timeEntries} meId={meId} canManage={canManage} readOnly={readOnly} notify={notify} onChanged={onChanged} />
    </div>
  );
}

/** Todos os anexos do chamado, de todas as mensagens. */
export function FilesTab({ ticket, meId }: { ticket: TicketDetail; meId: string }) {
  const t = useTranslations("desk.workspace.files");
  const format = useFormatter();
  const files = ticket.messages.flatMap((m) => (m.attachments ?? []).map((a) => ({ a, m })));
  if (!files.length) return <div className="mx-auto max-w-[1100px]"><Card className="p-5"><EmptyState compact icon={Paperclip} title={t("empty")} body={t("emptyBody")} /></Card></div>;
  return (
    <div className="mx-auto max-w-[1100px]">
      <Card className="p-5" aria-label={t("title")}>
        <PanelHeader icon={Paperclip} title={t("title")} />
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          {files.map(({ a, m }) => (
            <div key={a.id} className="space-y-1">
              <AttachmentList items={[a]} path={`tickets/${ticket.id}`} />
              <p className="flex items-center gap-1.5 pl-1 text-[11px] text-ax-muted">
                {m.visibility === "internal" && <span className="font-semibold uppercase text-ax-warning">{t("internal")}</span>}
                {m.authorId === meId ? t("you") : m.authorName ?? "—"} · {format.dateTime(new Date(m.createdAt), { dateStyle: "short", timeStyle: "short" })}
              </p>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}

const ICONS: Record<string, typeof History> = {
  "ticket.created": Plus, "ticket.updated": PenLine, "ticket.message_added": MessageSquare, "ticket.attachment_uploaded": Paperclip,
  "time_entry.created": Timer, "time_entry.updated": Clock3, "time_entry.deleted": Trash2, "ai.ticket_triage": Bot,
  "ai.approval.approved": CheckCircle2, "ai.approval.rejected": Trash2, "ticket.approval_requested": ShieldCheck,
  "ticket.approval_approved": ShieldCheck, "ticket.approval_rejected": ShieldCheck, "ticket.reopened": RefreshCw, "ticket.resolved": CheckCircle2,
  "ticket.sla_breached": Clock3, "ai.flow_proposal": Bot, "flow.started": Workflow, "flow.failed": Workflow, "flow.cancelled": Workflow, "flow.retried": Workflow,
  "flow.task_completed": CheckCircle2, "flow.task_overdue": Clock3,
};
const KNOWN = Object.keys(ICONS);

/** Como um evento da auditoria aparece na tela: quem, o que fez e o detalhe. */
export function useEventText() {
  const t = useTranslations("desk.workspace.audit");
  const ts = useTranslations("desk.status");
  const tp = useTranslations("desk.priority");

  const detail = (e: HistoryEvent) => {
    const md = e.metadata ?? {};
    if (e.action === "ticket.updated" && md.changes && typeof md.changes === "object") {
      // O tipo da organização já diz o que mudou; o do sistema só acompanha.
      return Object.entries(md.changes as Record<string, { from: unknown; to: unknown }>).filter(([k], _, all) => k !== "type" || !all.some(([x]) => x === "typeId")).map(([k, v]) => {
        if (k === "status") return t("changed.status", { from: ts(String(v.from) as "open"), to: ts(String(v.to) as "open") });
        if (k === "priority") return t("changed.priority", { from: tp(String(v.from) as "low"), to: tp(String(v.to) as "low") });
        return t.has(`fields.${k}` as "fields.assigneeId") ? t("changed.field", { field: t(`fields.${k}` as "fields.assigneeId") }) : t("changed.field", { field: k });
      }).join(" · ");
    }
    // Nome do fluxo e, em tarefa, o que foi feito: textos cadastrados pela organização.
    if (e.action.startsWith("flow.")) return [md.flowName, md.task, md.comment].filter((x) => typeof x === "string" && x).join(" · ") || null;
    if (e.action.startsWith("time_entry") && typeof md.minutes === "number") return formatTotal(md.minutes);
    // Mensagem, reabertura e recusa também mudam o status por conta própria.
    const st = (md.changes as { status?: { from: string; to: string } } | undefined)?.status;
    const moved = st ? t("changed.status", { from: ts(st.from as "open"), to: ts(st.to as "open") }) : null;
    if (e.action === "ticket.message_added") return [t(md.visibility === "internal" ? "internalNote" : "publicReply"), moved].filter(Boolean).join(" · ");
    if (moved) return moved;
    return null;
  };

  return {
    detail,
    actor: (e: HistoryEvent) => e.actorName ?? t(e.actorType === "agent" ? "ai" : "system"),
    action: (e: HistoryEvent) => (KNOWN.includes(e.action) ? t(`actions.${e.action.replaceAll(".", "_")}` as "actions.ticket_created") : e.action),
    icon: (e: HistoryEvent) => ICONS[e.action] ?? FileText,
  };
}

/** Trilha de auditoria do chamado (append-only), mais recente primeiro. */
export function HistoryTab({ ticketId, refreshKey }: { ticketId: string; refreshKey: string }) {
  const t = useTranslations("desk.workspace.audit");
  const text = useEventText();
  const format = useFormatter();
  const [events, setEvents] = useState<HistoryEvent[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    api.get<HistoryEvent[]>(`tickets/${ticketId}/history`).then((e) => alive && setEvents(e), () => alive && setFailed(true));
    return () => { alive = false; };
  }, [ticketId, refreshKey]);

  if (failed) return <p className="text-center text-sm text-ax-muted">{t("error")}</p>;
  return (
    <div className="mx-auto max-w-[1100px]">
      <Card className="p-5" aria-label={t("title")}>
        <PanelHeader icon={History} title={t("title")} />
        {events === null ? <div className="mt-3 space-y-2">{[0, 1, 2, 3].map((i) => <div key={i} className="ax-skeleton h-10 rounded-ax-sm" />)}</div>
          : events.length === 0 ? <EmptyState compact icon={History} title={t("empty")} /> : (
          <ol className="relative mt-4 space-y-4 before:absolute before:bottom-2 before:left-[15px] before:top-2 before:w-px before:bg-ax-border">
            {events.map((e) => {
              const Icon = text.icon(e);
              const d = text.detail(e);
              return (
                <li key={e.id} className="relative flex gap-3">
                  <span className="z-10 grid size-8 flex-none place-items-center rounded-full border border-ax-border bg-ax-surface-2 text-ax-muted"><Icon aria-hidden className="size-4" /></span>
                  <div className="min-w-0 flex-1 pt-1 text-sm">
                    <p>
                      <b className="font-semibold">{text.actor(e)}</b>{" "}
                      <span className="text-ax-muted">{text.action(e)}</span>
                    </p>
                    {d && <p className="mt-0.5 text-xs text-ax-text/85">{d}</p>}
                    <time className="text-[11px] tabular-nums text-ax-subtle">{format.dateTime(new Date(e.createdAt), { dateStyle: "short", timeStyle: "medium" })}</time>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </Card>
    </div>
  );
}
