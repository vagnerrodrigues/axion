"use client";

import { Building2, CalendarClock, ChevronDown, ChevronRight, Clock3, FileText, Hourglass, Mail, Phone, SlidersHorizontal, Star, User, UserCheck } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";
import { Avatar, Card, PanelHeader, Tooltip } from "@/components/ui/primitives";
import { Link } from "@/i18n/navigation";
import { PRIORITIES, STATUSES, type Contact, type Person, type Priority, type TicketDetail, type Usage } from "@/lib/desk/api";
import { formatTotal } from "@/lib/desk/duration";
import { SlaDue } from "../ui";
import { PRIORITY_DOT, Spinner, statusTone } from "./parts";
import { totals } from "./TimeEntries";

const selectCls =
  "w-full appearance-none rounded-ax-sm border border-transparent bg-transparent py-1.5 pl-6 pr-7 text-sm font-medium text-ax-text transition-colors hover:border-ax-border hover:bg-ax-bg focus:border-ax-accent/60 focus:bg-ax-bg focus:outline-none disabled:opacity-60";

function Field({ label, children, busy }: { label: string; children: ReactNode; busy?: boolean }) {
  return (
    <div className="grid grid-cols-[104px_minmax(0,1fr)] items-center gap-2">
      <dt className="flex items-center gap-1.5 text-xs text-ax-muted">{label}{busy && <Spinner className="size-3" />}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

/** Gestão do chamado: status, prioridade, responsável e prazos, com alteração direta. */
export function ManagementPanel({ ticket, people, meId, readOnly, onPatch }: {
  ticket: TicketDetail; people: Person[]; meId: string; readOnly?: boolean;
  onPatch: (change: Record<string, unknown>, key: string) => Promise<void>;
}) {
  const t = useTranslations("desk.workspace.manage");
  const ts = useTranslations("desk.status");
  const tp = useTranslations("desk.priority");
  const format = useFormatter();
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (key: string, change: Record<string, unknown>) => { setBusy(key); await onPatch(change, key); setBusy(null); };
  const tone = statusTone(ticket.status);
  const assignee = people.find((p) => p.identityId === ticket.assigneeId);

  return (
    <Card className="p-5" aria-label={t("title")}>
      <PanelHeader icon={SlidersHorizontal} title={t("title")} />
      <dl className="mt-3 space-y-1">
        <Field label={t("status")} busy={busy === "status"}>
          <div className="relative">
            <span className={`pointer-events-none absolute left-2 top-1/2 size-2 -translate-y-1/2 rounded-full ${tone.dot}`} />
            <select aria-label={t("status")} className={selectCls} value={ticket.status} disabled={readOnly || !!busy}
              onChange={(e) => run("status", { status: e.target.value })}>
              {STATUSES.map((s) => <option key={s} value={s}>{ts(s)}</option>)}
            </select>
            <ChevronDown aria-hidden className="pointer-events-none absolute right-2 top-1/2 size-3.5 -translate-y-1/2 text-ax-muted" />
          </div>
        </Field>
        <Field label={t("priority")} busy={busy === "priority"}>
          <div className="relative">
            <span className={`pointer-events-none absolute left-2 top-1/2 size-2 -translate-y-1/2 rounded-full ${PRIORITY_DOT[ticket.priority]}`} />
            <select aria-label={t("priority")} className={selectCls} value={ticket.priority} disabled={readOnly || !!busy}
              onChange={(e) => run("priority", { priority: e.target.value as Priority })}>
              {PRIORITIES.map((p) => <option key={p} value={p}>{tp(p)}</option>)}
            </select>
            <ChevronDown aria-hidden className="pointer-events-none absolute right-2 top-1/2 size-3.5 -translate-y-1/2 text-ax-muted" />
          </div>
        </Field>
        <Field label={t("assignee")} busy={busy === "assignee"}>
          <div className="relative">
            <span className="pointer-events-none absolute left-1 top-1/2 -translate-y-1/2">
              {assignee ? <Avatar name={assignee.name} size={18} /> : <User aria-hidden className="size-4 text-ax-muted" />}
            </span>
            <select aria-label={t("assignee")} className={selectCls} value={ticket.assigneeId ?? ""} disabled={readOnly || !!busy}
              onChange={(e) => run("assignee", { assigneeId: e.target.value || null })}>
              <option value="">{t("unassigned")}</option>
              {people.map((p) => <option key={p.identityId} value={p.identityId}>{p.identityId === meId ? t("me", { name: p.name }) : p.name}</option>)}
              {ticket.assigneeId && !assignee && <option value={ticket.assigneeId}>{t("formerMember")}</option>}
            </select>
            <ChevronDown aria-hidden className="pointer-events-none absolute right-2 top-1/2 size-3.5 -translate-y-1/2 text-ax-muted" />
          </div>
        </Field>
        {!readOnly && ticket.assigneeId !== meId && (
          <div className="pl-[112px]">
            <button type="button" disabled={!!busy} onClick={() => run("assignee", { assigneeId: meId })}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-ax-accent hover:underline disabled:opacity-50">
              <UserCheck aria-hidden className="size-3.5" />{t("assignMe")}
            </button>
          </div>
        )}
        <div className="!mt-3 space-y-2.5 border-t border-ax-border pt-3">
          <Field label={t("due")}>
            <span className="flex items-center gap-2 text-sm">
              <CalendarClock aria-hidden className="size-4 text-ax-muted" />
              {ticket.resolutionDueAt ? format.dateTime(new Date(ticket.resolutionDueAt), { dateStyle: "short", timeStyle: "short" }) : <span className="text-ax-muted">{t("noSla")}</span>}
            </span>
          </Field>
          <Field label={t("sla")}>
            <span className="flex items-center gap-2"><Hourglass aria-hidden className="size-4 text-ax-muted" /><SlaDue t={ticket} /></span>
          </Field>
          <Field label={t("firstResponse")}>
            <span className="flex items-center gap-2 text-xs">
              <Clock3 aria-hidden className="size-4 text-ax-muted" />
              {ticket.firstRespondedAt
                ? <span className={ticket.firstResponseBreached ? "text-ax-danger" : "text-ax-success"}>{t("answered", { at: format.dateTime(new Date(ticket.firstRespondedAt), { dateStyle: "short", timeStyle: "short" }) })}</span>
                : ticket.firstResponseDueAt ? <span className={ticket.firstResponseBreached ? "text-ax-danger" : "text-ax-muted"}>{t("pendingUntil", { at: format.dateTime(new Date(ticket.firstResponseDueAt), { dateStyle: "short", timeStyle: "short" }) })}</span>
                : <span className="text-ax-muted">—</span>}
            </span>
          </Field>
          {ticket.slaPausedAt && <p className="text-xs text-ax-warning">{t("paused")}</p>}
        </div>
      </dl>
    </Card>
  );
}

/** Empresa, pessoa solicitante e contrato do chamado. */
export function RelationPanel({ ticket, contacts, usage, readOnly, onPatch }: {
  ticket: TicketDetail; contacts: Contact[]; usage: Usage | null; readOnly?: boolean;
  onPatch: (change: Record<string, unknown>, key: string) => Promise<void>;
}) {
  const t = useTranslations("desk.workspace.relation");
  const format = useFormatter();
  const [changing, setChanging] = useState(false);
  const c = ticket.contact;
  return (
    <Card className="p-5" aria-label={t("title")}>
      <PanelHeader icon={Building2} title={t("title")} />
      <div className="mt-3 space-y-1">
        {ticket.client ? (
          <Link href={`/clients/${ticket.client.id}`} className="group flex items-center gap-2.5 rounded-ax-sm px-1.5 py-1.5 text-sm hover:bg-ax-surface-2">
            <Building2 aria-hidden className="size-4 text-ax-muted" /><span className="flex-1 truncate font-medium">{ticket.client.name}</span>
            <ChevronRight aria-hidden className="size-4 text-ax-subtle group-hover:text-ax-text" />
          </Link>
        ) : <p className="px-1.5 py-1.5 text-sm text-ax-muted">{t("noClient")}</p>}
        {c ? (
          <Link href={`/contacts/${c.id}`} className="group flex items-center gap-2.5 rounded-ax-sm px-1.5 py-1.5 text-sm hover:bg-ax-surface-2">
            <User aria-hidden className="size-4 text-ax-muted" /><span className="flex-1 truncate">{c.name}</span>
            {c.isVip && <Tooltip content={t("vip")}><Star aria-label={t("vip")} className="size-3.5 fill-ax-warning text-ax-warning" /></Tooltip>}
            <ChevronRight aria-hidden className="size-4 text-ax-subtle group-hover:text-ax-text" />
          </Link>
        ) : <p className="px-1.5 py-1.5 text-sm text-ax-muted">{t("noContact")}</p>}
        {c && (c.email || c.phone || c.jobTitle) && (
          <div className="space-y-1 px-1.5 pb-1 text-xs text-ax-muted">
            {c.jobTitle && <p className="pl-[26px]">{c.jobTitle}</p>}
            {c.email && <a href={`mailto:${c.email}`} className="flex items-center gap-2.5 hover:text-ax-text"><Mail aria-hidden className="size-3.5" /><span className="truncate">{c.email}</span></a>}
            {c.phone && <a href={`tel:${c.phone}`} className="flex items-center gap-2.5 hover:text-ax-text"><Phone aria-hidden className="size-3.5" />{c.phone}</a>}
          </div>
        )}
        {ticket.client && !readOnly && (changing ? (
          <select autoFocus aria-label={t("changeContact")} className="mt-1 w-full rounded-ax-sm border border-ax-border bg-ax-bg px-2 py-1.5 text-sm"
            value={ticket.contactId ?? ""} onBlur={() => setChanging(false)}
            onChange={async (e) => { if (e.target.value) { await onPatch({ contactId: e.target.value }, "contact"); setChanging(false); } }}>
            {!ticket.contactId && <option value="">{t("noContact")}</option>}
            {contacts.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        ) : contacts.length > 1 && (
          <button type="button" onClick={() => setChanging(true)} className="px-1.5 text-xs font-medium text-ax-accent hover:underline">{t("changeContact")}</button>
        ))}
      </div>
      {ticket.contract && (
        <div className="mt-3 space-y-1.5 border-t border-ax-border pt-3">
          <p className="flex items-center gap-2 text-xs text-ax-muted"><FileText aria-hidden className="size-3.5" />
            <span className="truncate">{t("contract", { code: ticket.contract.code, name: ticket.contract.name })}</span></p>
          {usage && (
            <>
              <div className="flex justify-between text-xs"><span className="text-ax-muted">{t("usage")}</span>
                <span className="tabular-nums">{format.number(usage.billableHours, { maximumFractionDigits: 1 })}{usage.hoursIncluded !== null && ` / ${usage.hoursIncluded}`} h</span></div>
              {usage.usageRatio !== null && (
                <div className="h-1.5 overflow-hidden rounded-full bg-ax-surface-3" role="progressbar" aria-label={t("usage")}
                  aria-valuenow={Math.round(usage.usageRatio * 100)} aria-valuemin={0} aria-valuemax={100}>
                  <div className={`h-full rounded-full ${usage.alert === "exceeded" ? "bg-ax-danger" : usage.alert === "warning" ? "bg-ax-warning" : "bg-ax-success"}`}
                    style={{ width: `${Math.min(100, usage.usageRatio * 100)}%` }} />
                </div>
              )}
              {usage.alert && usage.alert !== "ok" && <p className="text-xs text-ax-warning">{t(`alert.${usage.alert}`)}</p>}
            </>
          )}
        </div>
      )}
    </Card>
  );
}

/** Resumo de horas do chamado (atualiza a cada apontamento). */
export function HoursPanel({ ticket, meId }: { ticket: TicketDetail; meId: string }) {
  const t = useTranslations("desk.workspace.hours");
  const s = totals(ticket.timeEntries, meId);
  const pct = s.total ? (s.billable / s.total) * 100 : 0;
  return (
    <Card className="p-5" aria-label={t("title")}>
      <PanelHeader icon={Clock3} title={t("title")} />
      <p className="mt-3 flex items-baseline justify-between">
        <span className="text-xs text-ax-muted">{t("total")}</span>
        <span className="text-2xl font-semibold tabular-nums tracking-tight">{formatTotal(s.total)}</span>
      </p>
      <div className="mt-2 flex h-1.5 overflow-hidden rounded-full bg-ax-surface-3" aria-hidden>
        <span className="h-full bg-ax-accent transition-[width] duration-300" style={{ width: `${pct}%` }} />
      </div>
      <dl className="mt-3 space-y-1.5 text-sm">
        <div className="flex items-center justify-between"><dt className="flex items-center gap-2 text-ax-muted"><span className="size-2 rounded-full bg-ax-accent" />{t("billable")}</dt><dd className="tabular-nums">{formatTotal(s.billable)}</dd></div>
        <div className="flex items-center justify-between"><dt className="flex items-center gap-2 text-ax-muted"><span className="size-2 rounded-full bg-ax-subtle" />{t("nonBillable")}</dt><dd className="tabular-nums">{formatTotal(s.nonBillable)}</dd></div>
        <div className="flex items-center justify-between border-t border-ax-border pt-1.5 text-xs"><dt className="text-ax-muted">{t("mine")}</dt><dd className="tabular-nums">{formatTotal(s.mine)}</dd></div>
      </dl>
    </Card>
  );
}
