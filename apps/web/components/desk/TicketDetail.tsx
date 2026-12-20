"use client";

import {
  ArrowLeft, Building2, CheckCircle2, ChevronDown, Clock3, Copy, Ellipsis, FileText, Flag, Hourglass, Link2, PauseCircle, RefreshCw,
  Timer, User, UserCheck, UserMinus, Users,
} from "lucide-react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Avatar, Card, Skeleton, Tooltip } from "@/components/ui/primitives";
import { CommandSearch } from "@/components/dashboard/CommandSearch";
import { Link, useRouter } from "@/i18n/navigation";
import { api, ApiError, PRIORITIES, type Contact, type Person, type Priority, type TicketDetail as T, type Usage } from "@/lib/desk/api";
import { formatTotal } from "@/lib/desk/duration";
import { AiPanel } from "./AiPanel";
import { useMe } from "./AppShell";
import { ActivityLogger } from "./ticket/ActivityLogger";
import { Menu, PRIORITY_DOT, PRIORITY_PILL, secondaryBtn, statusTone, Toasts, useToasts } from "./ticket/parts";
import { ReplyComposer, type ReplyHandle } from "./ticket/ReplyComposer";
import { ItsmPanels } from "./ticket/ItsmPanels";
import { HoursPanel, ManagementPanel, RelationPanel } from "./ticket/SidePanels";
import { Timeline } from "./ticket/Timeline";
import { TimeEntries, totals } from "./ticket/TimeEntries";

const MANAGERS = ["admin", "manager"];

/**
 * Estação de trabalho do consultor: ler, analisar, responder, registrar a atividade com as horas
 * e atualizar o chamado sem sair da tela. Coluna principal (~70%) = trabalho; lateral (~30%) = contexto.
 */
export function TicketDetail({ id }: { id: string }) {
  const t = useTranslations("desk.workspace");
  const me = useMe();
  const readOnly = !!me.support;
  const [ticket, setTicket] = useState<T | null>(null);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [error, setError] = useState<string | null>(null);
  const { toasts, push } = useToasts();
  const reply = useRef<ReplyHandle>(null);

  const apply = useCallback((tk: T) => {
    setTicket(tk);
    if (tk.clientOrgId) api.get<Contact[]>(`contacts?clientId=${tk.clientOrgId}`).then(setContacts, () => {});
    if (tk.contractId) api.get<Usage>(`contracts/${tk.contractId}/usage`).then(setUsage, () => {});
    else setUsage(null);
  }, []);
  const fail = useCallback((e: unknown) => setError(e instanceof ApiError && e.status === 404 ? t("notFound") : t("loadError")), [t]);
  const load = useCallback(() => api.get<T>(`tickets/${id}`).then(apply, fail), [id, apply, fail]);

  useEffect(() => {
    let alive = true;
    api.get<Person[]>("people").then((p) => alive && setPeople(p.filter((x) => x.role !== "requester")), () => {});
    api.get<T>(`tickets/${id}`).then((tk) => alive && apply(tk), (e) => alive && fail(e));
    return () => { alive = false; };
  }, [id, apply, fail]);

  /** Alteração com trava otimista; em conflito recarrega e avisa. */
  const patch = useCallback(async (change: Record<string, unknown>, key: string) => {
    if (!ticket) return;
    try {
      await api.patch(`tickets/${id}`, { version: ticket.version, ...change });
      push("success", t(`saved.${key as "status"}`));
    } catch (e) {
      push("error", e instanceof ApiError && e.code === "version_conflict" ? t("conflict") : e instanceof ApiError && e.code === "approval_pending" ? t("approvalPending") : t("saveError"));
    }
    await load();
  }, [ticket, id, push, t, load]);

  if (error) return (
    <main className="mx-auto max-w-3xl px-4 py-16 text-center">
      <p className="text-ax-muted">{error}</p>
      <Link href="/tickets" className={`${secondaryBtn} mt-4`}><ArrowLeft aria-hidden className="size-4" />{t("back")}</Link>
    </main>
  );
  if (!ticket) return <LoadingState />;

  const sum = totals(ticket.timeEntries, me.identity.id);
  const canManage = MANAGERS.includes(me.role ?? "");

  return (
    <main className="mx-auto w-full max-w-[1680px] px-4 py-5 md:px-6 lg:py-6 xl:px-8">
      <Header ticket={ticket} people={people} meId={me.identity.id} readOnly={readOnly} onPatch={patch} onReload={load} notify={push} />

      <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,7fr)_minmax(320px,3fr)]">
        <div className="min-w-0 space-y-5">
          <Kpis ticket={ticket} usage={usage} total={sum.total} billable={sum.billable} />
          <Timeline ticket={ticket} meId={me.identity.id} />
          <ReplyComposer ref={reply} ticketId={id} status={ticket.status} readOnly={readOnly} notify={push}
            onSent={async (then) => {
              if (then === "keep") return load();
              // versão nova: a primeira resposta pública pode ter mudado o chamado
              const fresh = await api.get<T>(`tickets/${id}`);
              try { await api.patch(`tickets/${id}`, { version: fresh.version, status: then }); push("success", t("saved.status")); }
              catch { push("error", t("saveError")); }
              await load();
            }} />
          <ActivityLogger ticketId={id} readOnly={readOnly} notify={push} onLogged={load} />
          <TimeEntries ticketId={id} entries={ticket.timeEntries} meId={me.identity.id} canManage={canManage} readOnly={readOnly} notify={push} onChanged={load} />
        </div>

        <aside className="min-w-0 space-y-5 lg:sticky lg:top-5 lg:max-h-[calc(100dvh-2.5rem)] lg:self-start lg:overflow-y-auto lg:pb-2 lg:[scrollbar-width:thin]" aria-label={t("sidebar")}>
          <AiPanel ticketId={id} readOnly={readOnly} current={{ priority: ticket.priority, type: ticket.type }} onApplied={load}
            onUseDraft={(text) => { reply.current?.applyDraft(text); push("success", t("draftApplied")); }} />
          <ManagementPanel ticket={ticket} people={people} meId={me.identity.id} readOnly={readOnly} onPatch={patch} />
          <ItsmPanels ticket={ticket} onDone={load} />
          <RelationPanel ticket={ticket} contacts={contacts} usage={usage} readOnly={readOnly} onPatch={patch} />
          <HoursPanel ticket={ticket} meId={me.identity.id} />
        </aside>
      </div>
      <Toasts toasts={toasts} />
    </main>
  );
}

/* ------------------------------------------------------------------ */

function Header({ ticket, people, meId, readOnly, onPatch, onReload, notify }: {
  ticket: T; people: Person[]; meId: string; readOnly: boolean;
  onPatch: (change: Record<string, unknown>, key: string) => Promise<void>; onReload: () => Promise<void>;
  notify: (tone: "success" | "error", text: string) => void;
}) {
  const t = useTranslations("desk.workspace");
  const ts = useTranslations("desk.status");
  const tp = useTranslations("desk.priority");
  const tt = useTranslations("desk.ticket.types");
  const router = useRouter();
  const assignee = people.find((p) => p.identityId === ticket.assigneeId);
  const tone = statusTone(ticket.status);
  const closed = ["resolved", "closed", "cancelled"].includes(ticket.status);

  return (
    <header className="relative">
      <div className="flex items-center justify-between gap-3">
        <button type="button" onClick={() => (history.length > 1 ? router.back() : router.push("/tickets"))}
          className="inline-flex items-center gap-2 rounded-ax-sm py-1 pr-2 text-sm text-ax-muted transition-colors hover:text-ax-text">
          <ArrowLeft aria-hidden className="size-4" />{t("back")}
        </button>
        <CommandSearch />
      </div>

      <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h1 className="flex flex-wrap items-baseline gap-x-3 text-[26px] font-semibold leading-tight tracking-tight sm:text-[30px]">
            <span className="tabular-nums text-ax-text">#{ticket.number}</span>
            <span className="min-w-0 break-words">{ticket.subject}</span>
          </h1>
          <p className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-ax-muted">
            <span className="inline-flex items-center gap-1.5"><Building2 aria-hidden className="size-4" />
              {ticket.client ? <Link href={`/clients/${ticket.client.id}`} className="text-ax-text hover:text-ax-accent">{ticket.client.name}</Link> : t("noClient")}</span>
            <span className="inline-flex items-center gap-1.5"><User aria-hidden className="size-4" />
              {ticket.contact ? <Link href={`/contacts/${ticket.contact.id}`} className="text-ax-text hover:text-ax-accent">{ticket.contact.name}</Link> : t("noContact")}</span>
            <span className="inline-flex items-center gap-1.5"><FileText aria-hidden className="size-4" />{tt(ticket.type as "incident")}</span>
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Tooltip content={t("priority")}>
              <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold ${PRIORITY_PILL[ticket.priority]}`}>
                <span className={`size-2 rounded-full ${PRIORITY_DOT[ticket.priority]}`} />{tp(ticket.priority)}
              </span>
            </Tooltip>
            <Tooltip content={t("status")}>
              <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold ${tone.pill}`}>
                <span className={`size-2 rounded-full ${tone.dot}`} />{ts(ticket.status)}
              </span>
            </Tooltip>
            <Tooltip content={t("assignee")}>
              <span className="inline-flex items-center gap-2 rounded-full border border-ax-border bg-ax-surface py-0.5 pl-0.5 pr-3 text-xs font-medium">
                {assignee ? <Avatar name={assignee.name} size={22} /> : <span className="grid size-[22px] place-items-center rounded-full bg-ax-surface-3"><User aria-hidden className="size-3 text-ax-muted" /></span>}
                {assignee ? (assignee.identityId === meId ? t("manage.me", { name: assignee.name }) : assignee.name) : t("manage.unassigned")}
              </span>
            </Tooltip>
          </div>
        </div>

        {!readOnly && (
          <div className="flex flex-wrap items-center gap-2">
            <Menu label={t("actions.assignee")} width="w-64"
              trigger={<><Users aria-hidden className="size-4" /><span className="hidden sm:inline">{t("actions.assignee")}</span><ChevronDown aria-hidden className="size-3.5 text-ax-muted" /></>}
              items={[
                ...(ticket.assigneeId !== meId ? [{ key: "me", label: t("manage.assignMe"), icon: UserCheck, onSelect: () => onPatch({ assigneeId: meId }, "assignee") }, "sep" as const] : []),
                ...people.map((p) => ({ key: p.identityId, label: p.name, checked: p.identityId === ticket.assigneeId,
                  onSelect: () => onPatch({ assigneeId: p.identityId }, "assignee") })),
                ...(ticket.assigneeId ? ["sep" as const, { key: "none", label: t("manage.unassign"), icon: UserMinus, onSelect: () => onPatch({ assigneeId: null }, "assignee") }] : []),
              ]} />
            <Menu label={t("actions.priority")} width="w-52"
              trigger={<><Flag aria-hidden className="size-4" /><span className="hidden sm:inline">{t("actions.priority")}</span><ChevronDown aria-hidden className="size-3.5 text-ax-muted" /></>}
              items={PRIORITIES.map((p: Priority) => ({
                key: p, checked: p === ticket.priority, onSelect: () => onPatch({ priority: p }, "priority"),
                label: <span className="inline-flex items-center gap-2"><span className={`size-2 rounded-full ${PRIORITY_DOT[p]}`} />{tp(p)}</span>,
              }))} />
            <Menu label={t("actions.more")} width="w-64"
              trigger={<><Ellipsis aria-hidden className="size-4" /><span className="hidden sm:inline">{t("actions.more")}</span></>}
              items={[
                ...(!closed ? [
                  { key: "pending", label: t("actions.pending"), icon: PauseCircle, onSelect: () => onPatch({ status: "pending_customer" }, "status") },
                  { key: "resolve", label: t("actions.resolve"), icon: CheckCircle2, onSelect: () => onPatch({ status: "resolved" }, "status") },
                ] : [{ key: "reopen", label: t("actions.reopen"), icon: RefreshCw, onSelect: () => onPatch({ status: "open" }, "status") }]),
                "sep",
                { key: "copy", label: t("actions.copyLink"), icon: Link2, onSelect: () => navigator.clipboard?.writeText(location.href).then(() => notify("success", t("actions.copied")), () => notify("error", t("actions.copyError"))) },
                { key: "copyn", label: t("actions.copyNumber"), icon: Copy, onSelect: () => navigator.clipboard?.writeText(`#${ticket.number} ${ticket.subject}`).then(() => notify("success", t("actions.copied")), () => notify("error", t("actions.copyError"))) },
                ...(ticket.client ? [{ key: "client", label: t("actions.openClient"), icon: Building2, onSelect: () => router.push(`/clients/${ticket.client!.id}`) }] : []),
                { key: "reload", label: t("actions.reload"), icon: RefreshCw, onSelect: () => { void onReload(); } },
              ]} />
          </div>
        )}
      </div>
    </header>
  );
}

/* ------------------------------------------------------------------ */

function Kpi({ icon: Icon, label, value, accent, children, tone }: {
  icon: typeof Timer; label: string; value: ReactNode; accent?: boolean; children?: ReactNode; tone?: string;
}) {
  return (
    <Card as="div" className={`relative overflow-hidden p-4 ${accent ? "border-ax-accent/50 bg-gradient-to-br from-ax-accent to-ax-accent-2 text-ax-accent-contrast shadow-ax-accent" : ""}`}>
      <div className="flex items-start gap-3">
        <Icon aria-hidden className={`mt-0.5 size-5 flex-none ${accent ? "text-ax-accent-contrast/85" : tone ?? "text-ax-muted"}`} />
        <div className="min-w-0 flex-1">
          <p className={`truncate text-xl font-semibold tabular-nums tracking-tight ${accent ? "" : tone ?? ""}`}>{value}</p>
          <p className={`mt-0.5 text-xs leading-snug ${accent ? "text-ax-accent-contrast/80" : "text-ax-muted"}`}>{label}</p>
        </div>
      </div>
      {children}
    </Card>
  );
}

function Bar({ pct, cls }: { pct: number; cls: string }) {
  return <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-ax-surface-3" aria-hidden><div className={`h-full rounded-full ${cls}`} style={{ width: `${Math.max(2, Math.min(100, pct))}%` }} /></div>;
}

/** Indicadores do chamado, todos de dados reais: horas, prazo de solução, primeira resposta e contrato. */
function Kpis({ ticket, usage, total, billable }: { ticket: T; usage: Usage | null; total: number; billable: number }) {
  const t = useTranslations("desk.workspace.kpi");
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const closed = ["resolved", "closed", "cancelled"].includes(ticket.status);

  let sla: { value: string; tone: string; pct: number; bar: string } = { value: t("noSla"), tone: "text-ax-muted", pct: 0, bar: "bg-ax-surface-3" };
  if (ticket.resolutionDueAt) {
    const due = new Date(ticket.resolutionDueAt).getTime();
    const start = new Date(ticket.createdAt).getTime();
    const end = closed && ticket.resolvedAt ? new Date(ticket.resolvedAt).getTime() : now.getTime();
    const left = due - end;
    const pct = ((end - start) / Math.max(1, due - start)) * 100;
    const breached = ticket.resolutionBreached || left < 0;
    sla = {
      value: closed ? t(breached ? "slaMissed" : "slaMet") : breached ? t("slaBreached") : formatLeft(left),
      tone: breached ? "text-ax-danger" : closed ? "text-ax-success" : left < 3_600_000 ? "text-ax-warning" : "",
      pct, bar: breached ? "bg-ax-danger" : pct > 75 ? "bg-ax-warning" : "bg-ax-accent",
    };
  }

  const fr = ticket.firstRespondedAt
    ? { value: formatLeft(new Date(ticket.firstRespondedAt).getTime() - new Date(ticket.createdAt).getTime()), label: t(ticket.firstResponseBreached ? "firstLate" : "firstDone"), tone: ticket.firstResponseBreached ? "text-ax-danger" : "text-ax-success" }
    : ticket.firstResponseDueAt
      ? { value: new Date(ticket.firstResponseDueAt).getTime() < now.getTime() ? t("slaBreached") : formatLeft(new Date(ticket.firstResponseDueAt).getTime() - now.getTime()), label: t("firstPending"), tone: ticket.firstResponseBreached || new Date(ticket.firstResponseDueAt).getTime() < now.getTime() ? "text-ax-danger" : "text-ax-warning" }
      : { value: "—", label: t("firstPending"), tone: "text-ax-muted" };

  return (
    <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
      <Kpi icon={Timer} accent label={t("hours", { billable: formatTotal(billable) })} value={formatTotal(total)}>
        {total > 0 && <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-black/20" aria-hidden><div className="h-full rounded-full bg-ax-accent-contrast/70" style={{ width: `${(billable / total) * 100}%` }} /></div>}
      </Kpi>
      <Kpi icon={Hourglass} label={ticket.slaPausedAt ? t("slaPaused") : t("sla")} value={sla.value} tone={sla.tone}>
        {ticket.resolutionDueAt && <Bar pct={sla.pct} cls={sla.bar} />}
      </Kpi>
      <Kpi icon={Clock3} label={fr.label} value={fr.value} tone={fr.tone} />
      <Kpi icon={FileText} label={t("contract")}
        value={usage ? `${format.number(usage.billableHours, { maximumFractionDigits: 1 })}${usage.hoursIncluded != null ? ` / ${usage.hoursIncluded}` : ""} h` : t("noContract")}
        tone={usage?.alert === "exceeded" ? "text-ax-danger" : usage?.alert === "warning" ? "text-ax-warning" : usage ? "" : "text-ax-muted"}>
        {usage?.usageRatio != null && <Bar pct={usage.usageRatio * 100} cls={usage.alert === "exceeded" ? "bg-ax-danger" : usage.alert === "warning" ? "bg-ax-warning" : "bg-ax-success"} />}
      </Kpi>
    </div>
  );
}

/** 2h15min, 3d 4h, 25min. */
function formatLeft(ms: number) {
  const min = Math.max(0, Math.round(Math.abs(ms) / 60_000));
  const d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), m = min % 60;
  if (d) return h ? `${d}d ${h}h` : `${d}d`;
  if (h) return m ? `${h}h${String(m).padStart(2, "0")}min` : `${h}h`;
  return `${m}min`;
}

function LoadingState() {
  return (
    <main className="mx-auto w-full max-w-[1680px] px-4 py-6 md:px-6 xl:px-8" aria-busy="true">
      <Skeleton className="h-4 w-20" />
      <Skeleton className="mt-4 h-8 w-2/3" />
      <Skeleton className="mt-3 h-4 w-1/3" />
      <div className="mt-6 grid gap-5 lg:grid-cols-[minmax(0,7fr)_minmax(320px,3fr)]">
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-20 rounded-ax-xl" />)}</div>
          <Skeleton className="h-64 rounded-ax-xl" />
          <Skeleton className="h-48 rounded-ax-xl" />
        </div>
        <div className="space-y-5"><Skeleton className="h-64 rounded-ax-xl" /><Skeleton className="h-56 rounded-ax-xl" /></div>
      </div>
    </main>
  );
}
