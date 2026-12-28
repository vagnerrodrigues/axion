"use client";

import { TicketSurveyPanel } from "@/components/surveys/TicketSurveyPanel";
import {
  ArrowLeft, BookOpen, Building2, CheckCircle2, ChevronDown, Copy, Ellipsis, FileText, Flag, Hourglass, Link2, ListChecks, Lock, MessagesSquare, NotebookPen,
  Paperclip, PanelRightClose, PanelRightOpen, PauseCircle, RefreshCw, Shapes, Timer, User, UserCheck, UserMinus, Users, History, X,
} from "lucide-react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Skeleton } from "@/components/ui/primitives";
import { Link, useRouter } from "@/i18n/navigation";
import { DATA_CHANGED } from "@/lib/assistant/api";
import { api, ApiError, PRIORITIES, type Contact, type Contract, type Person, type Priority, type Team, type TicketDetail as T, type Usage } from "@/lib/desk/api";
import { AiPanel } from "./AiPanel";
import { TicketFlows } from "@/components/flow/TicketFlows";
import { useMe } from "./AppShell";
import { formatLeft, Menu, PRIORITY_DOT, PRIORITY_PILL, primaryBtn, secondaryBtn, statusTone, Toasts, useToasts } from "./ticket/parts";
import { Composer, type ComposerHandle } from "./ticket/Composer";
import { Conversation } from "./ticket/Conversation";
import { ItsmPanels } from "./ticket/ItsmPanels";
import { AssigneePanel, DetailsPanel, ManagementPanel, QuickLinks, RelatedTickets, RelationPanel } from "./ticket/SidePanels";
import { StatusTimePanel } from "./ticket/StatusTime";
import { ActivityTab, FilesTab, HistoryTab } from "./ticket/Tabs";
import { copyText } from "@/lib/copy";

const MANAGERS = ["admin", "manager"];
const POLL_MS = 20_000;
const PANEL_KEY = "axion.ticket.panel";
type Tab = "chat" | "activity" | "files" | "history";

/**
 * Tela de atendimento: conversa estilo mensageiro no centro (~75%), editor fixo no rodapé com o
 * apontamento integrado e painel de contexto recolhível à direita (~25%). Tudo com dados reais;
 * a conversa se atualiza sozinha enquanto a aba está visível.
 */
export function TicketDetail({ id }: { id: string }) {
  const t = useTranslations("desk.workspace");
  const me = useMe();
  const readOnly = !!me.support;
  const [ticket, setTicket] = useState<T | null>(null);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [contracts, setContracts] = useState<Contract[]>([]);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [teams, setTeams] = useState<Team[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("chat");
  // O painel só aparece depois de carregar o chamado (cliente), então ler o localStorage aqui é seguro.
  const [panel, setPanel] = useState(() => typeof window === "undefined" || localStorage.getItem(PANEL_KEY) !== "closed");
  const [drawer, setDrawer] = useState(false);
  const { toasts, push } = useToasts();
  const composer = useRef<ComposerHandle>(null);
  /** Pergunta aberta: resolve com sim ou não. */
  const [asking, setAsking] = useState<((yes: boolean) => void) | null>(null);
  const contactFor = useRef<string | null>(null);

  const togglePanel = () => {
    if (window.matchMedia("(min-width: 1280px)").matches) {
      setPanel((p) => { localStorage.setItem(PANEL_KEY, p ? "closed" : "open"); return !p; });
    } else setDrawer((d) => !d);
  };

  const apply = useCallback((tk: T) => {
    setTicket(tk);
    if (tk.clientOrgId && contactFor.current !== tk.clientOrgId) {
      contactFor.current = tk.clientOrgId;
      api.get<Contact[]>(`contacts?clientId=${tk.clientOrgId}`).then(setContacts, () => {});
      api.get<Contract[]>(`contracts?clientId=${tk.clientOrgId}`).then(setContracts, () => {});
    }
    if (tk.contractId) api.get<Usage>(`contracts/${tk.contractId}/usage`).then(setUsage, () => {});
    else setUsage(null);
  }, []);
  const fail = useCallback((e: unknown) => setError(e instanceof ApiError && e.status === 404 ? t("notFound") : t("loadError")), [t]);
  const load = useCallback(() => api.get<T>(`tickets/${id}`).then(apply, fail), [id, apply, fail]);

  useEffect(() => {
    let alive = true;
    api.get<Person[]>("people").then((p) => alive && setPeople(p.filter((x) => x.role !== "requester")), () => {});
    api.get<Team[]>("teams").then((x) => alive && setTeams(x), () => {});
    api.get<T>(`tickets/${id}`).then((tk) => alive && apply(tk), (e) => alive && fail(e));
    return () => { alive = false; };
  }, [id, apply, fail]);

  // Tempo real dentro da arquitetura atual: consulta leve a cada 20s com a aba visível (e ao voltar para ela).
  useEffect(() => {
    const tick = () => { if (document.visibilityState === "visible") api.get<T>(`tickets/${id}`).then(apply, () => {}); };
    const timer = setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", tick);
    addEventListener(DATA_CHANGED, tick); // alteração confirmada no assistente
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", tick); removeEventListener(DATA_CHANGED, tick); };
  }, [id, apply]);

  /** Sem responsável, pergunta se a pessoa assume. Devolve o chamado pronto para interagir, ou null se ela não quis. */
  const ensureOwner = useCallback(async (): Promise<T | null> => {
    if (!ticket || ticket.assigneeId) return ticket;
    const yes = await new Promise<boolean>((resolve) => setAsking(() => resolve));
    setAsking(null);
    if (!yes) return null;
    try {
      await api.post(`tickets/${id}/assume`, {});
      push("success", t("owner.done"));
    } catch (e) {
      if (!(e instanceof ApiError && e.code === "already_assigned")) { push("error", t("owner.error")); return null; }
      push("success", t("owner.taken", { name: (e.body as { assigneeName: string | null }).assigneeName ?? "—" }));
    }
    try { const fresh = await api.get<T>(`tickets/${id}`); apply(fresh); return fresh; }
    catch { return null; }
  }, [ticket, id, push, t, apply]);

  /** Alteração com trava otimista; em conflito recarrega e avisa. */
  const patch = useCallback(async (change: Record<string, unknown>, key: string) => {
    // Encaminhar para alguém ou para uma equipe não exige responsável antes.
    const cur = Object.keys(change).every((k) => k === "assigneeId" || k === "teamId") ? ticket : await ensureOwner();
    if (!cur) return;
    try {
      await api.patch(`tickets/${id}`, { version: cur.version, ...change });
      push("success", t(`saved.${key as "status"}`));
    } catch (e) {
      push("error", e instanceof ApiError && e.code === "version_conflict" ? t("conflict") : e instanceof ApiError && e.code === "approval_pending" ? t("approvalPending") : e instanceof ApiError && e.code === "ticket_closed" ? t("ticketClosed") : t("saveError"));
    }
    await load();
  }, [ticket, id, push, t, load, ensureOwner]);

  if (error) return (
    <main className="mx-auto max-w-3xl px-4 py-16 text-center">
      <p className="text-ax-muted">{error}</p>
      <Link href="/tickets" className={`${secondaryBtn} mt-4`}><ArrowLeft aria-hidden className="size-4" />{t("back")}</Link>
    </main>
  );
  if (!ticket) return <LoadingState />;

  const canManage = MANAGERS.includes(me.role ?? "");
  const locked = readOnly || !ticket.assigneeId;
  const files = ticket.messages.reduce((n, m) => n + (m.attachments?.length ?? 0), 0);
  const tabs: { v: Tab; icon: typeof Timer; count?: number }[] = [
    { v: "chat", icon: MessagesSquare, count: ticket.messages.length + (ticket.description ? 1 : 0) },
    { v: "activity", icon: ListChecks, count: ticket.timeEntries.length },
    { v: "files", icon: Paperclip, count: files },
    { v: "history", icon: History },
  ];

  const side = (
    <>
      <DetailsPanel ticket={ticket} />
      <ManagementPanel ticket={ticket} readOnly={readOnly} onPatch={patch} />
      <StatusTimePanel ticketId={id} refreshKey={ticket.version} />
      <TicketSurveyPanel ticketId={id} refreshKey={ticket.version} />
      <TicketFlows ticketId={id} onChanged={load} notify={push} />
      <AiPanel ticketId={id} readOnly={readOnly} current={{ priority: ticket.priority, type: ticket.type }} onApplied={load}
        onUseDraft={(text) => { setTab("chat"); setDrawer(false); void ensureOwner().then((ok) => { if (ok) setTimeout(() => { composer.current?.applyDraft(text); push("success", t("draftApplied")); }, 50); }); }} />
      <ItsmPanels ticket={ticket} onDone={load} />
      <RelationPanel ticket={ticket} contacts={contacts} contracts={contracts} usage={usage} readOnly={readOnly} onPatch={patch} />
      <AssigneePanel ticket={ticket} people={people} teams={teams} meId={me.identity.id} readOnly={readOnly} onPatch={patch} />
      <QuickLinks ticket={ticket} canManage={canManage} />
      <RelatedTickets ticket={ticket} />
    </>
  );

  return (
    <main className="flex h-[calc(100dvh-3.5rem)] min-h-[560px] flex-col md:h-dvh">
      <Header ticket={ticket} people={people} teams={teams} meId={me.identity.id} readOnly={readOnly} panelOpen={panel}
        onPatch={patch} onReload={load} notify={push} onTogglePanel={togglePanel}
        onNote={() => { setTab("chat"); void ensureOwner().then((ok) => { if (ok) setTimeout(() => composer.current?.focusNote(), 50); }); }} />
      <Summary ticket={ticket} />

      <div className="flex min-h-0 flex-1">
        <section className="flex min-w-0 flex-1 flex-col" aria-label={t("conversation")}>
          <div role="tablist" aria-label={t("tabs.label")} className="flex flex-none items-center gap-1 overflow-x-auto border-b border-ax-border px-3 sm:px-5 xl:px-8">
            {tabs.map((x) => (
              <button key={x.v} type="button" role="tab" aria-selected={tab === x.v} onClick={() => setTab(x.v)}
                className={`relative inline-flex flex-none items-center gap-2 px-3 py-3 text-sm font-medium transition-colors ${tab === x.v ? "text-ax-text" : "text-ax-muted hover:text-ax-text"}`}>
                <x.icon aria-hidden className="size-4" />{t(`tabs.${x.v}`)}
                {x.count != null && <span className={`rounded-full px-1.5 text-[11px] tabular-nums ${tab === x.v ? "bg-ax-accent/15 text-ax-accent" : "bg-ax-surface-3 text-ax-muted"}`}>{x.count}</span>}
                {tab === x.v && <span className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-ax-accent" />}
              </button>
            ))}
          </div>

          {/* A conversa e o editor ficam montados para não perder o rascunho ao trocar de aba. */}
          <div className={tab === "chat" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
            <Conversation ticket={ticket} people={people} meId={me.identity.id} canManage={canManage} readOnly={locked} notify={push} onChanged={load} />
            {!readOnly && !ticket.assigneeId ? <TakeBar onTake={() => { void ensureOwner(); }} /> : <Composer ref={composer} ticketId={id} status={ticket.status} people={people} meId={me.identity.id} readOnly={readOnly} notify={push}
              onDone={async (then) => {
                if (then === "keep") return load();
                // versão nova: a primeira resposta pública pode ter mudado o chamado
                const fresh = await api.get<T>(`tickets/${id}`);
                try { await api.patch(`tickets/${id}`, { version: fresh.version, status: then }); push("success", t("saved.status")); }
                catch { push("error", t("saveError")); }
                await load();
              }} />}
          </div>
          {tab !== "chat" && (
            <div className="min-h-0 flex-1 overflow-y-auto px-3 py-5 [scrollbar-width:thin] sm:px-5 xl:px-8">
              {tab === "activity" && <ActivityTab ticket={ticket} meId={me.identity.id} canManage={canManage} readOnly={locked} notify={push} onChanged={load} />}
              {tab === "files" && <FilesTab ticket={ticket} meId={me.identity.id} />}
              {tab === "history" && <HistoryTab ticketId={id} refreshKey={`${ticket.version}-${ticket.messages.length}-${ticket.timeEntries.length}`} />}
            </div>
          )}
        </section>

        {panel && (
          <aside aria-label={t("sidebar")}
            className="hidden w-[25%] min-w-[340px] max-w-[440px] flex-none space-y-4 overflow-y-auto border-l border-ax-border bg-ax-bg/40 p-4 [scrollbar-width:thin] xl:block">
            {side}
          </aside>
        )}
      </div>

      {drawer && (
        <div className="fixed inset-0 z-50 xl:hidden" role="dialog" aria-modal="true" aria-label={t("sidebar")}>
          <button type="button" aria-label={t("closePanel")} className="ax-enter absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setDrawer(false)} />
          <aside className="ax-enter absolute inset-y-0 right-0 w-[min(92vw,420px)] space-y-4 overflow-y-auto border-l border-ax-border bg-ax-bg p-4 shadow-ax-pop">
            <div className="flex items-center justify-between">
              <p className="text-sm font-semibold">{t("sidebar")}</p>
              <button type="button" onClick={() => setDrawer(false)} aria-label={t("closePanel")} className="grid size-8 place-items-center rounded-ax-sm text-ax-muted hover:bg-ax-surface-2 hover:text-ax-text"><X aria-hidden className="size-4" /></button>
            </div>
            {side}
          </aside>
        </div>
      )}
      {asking && <OwnerDialog onAnswer={asking} />}
      <Toasts toasts={toasts} />
    </main>
  );
}

/* ------------------------------------------------------------------ */

type SlaState = { key: "none" | "paused" | "met" | "missed" | "breached" | "risk" | "ok"; tone: string; pct: number; bar: string; left: number };

function useSla(ticket: T): SlaState {
  const now = useNow({ updateInterval: 60_000 });
  const closed = ["resolved", "closed", "cancelled"].includes(ticket.status);
  if (!ticket.resolutionDueAt) return { key: "none", tone: "text-ax-muted", pct: 0, bar: "bg-ax-surface-3", left: 0 };
  const due = Date.parse(ticket.resolutionDueAt);
  const start = Date.parse(ticket.createdAt);
  const end = closed && ticket.resolvedAt ? Date.parse(ticket.resolvedAt) : now.getTime();
  const left = due - end;
  const pct = ((end - start) / Math.max(1, due - start)) * 100;
  const breached = ticket.resolutionBreached || left < 0;
  if (closed) return { key: breached ? "missed" : "met", tone: breached ? "text-ax-danger" : "text-ax-success", pct, bar: breached ? "bg-ax-danger" : "bg-ax-success", left };
  if (breached) return { key: "breached", tone: "text-ax-danger", pct: 100, bar: "bg-ax-danger", left };
  if (ticket.slaPausedAt) return { key: "paused", tone: "text-ax-info", pct, bar: "bg-ax-info", left };
  if (pct > 75 || left < 3_600_000) return { key: "risk", tone: "text-ax-warning", pct, bar: "bg-ax-warning", left };
  return { key: "ok", tone: "text-ax-success", pct, bar: "bg-ax-accent", left };
}

/** No lugar da caixa de resposta enquanto ninguém assume. */
function TakeBar({ onTake }: { onTake: () => void }) {
  const t = useTranslations("desk.workspace.owner");
  return (
    <div className="flex-none border-t border-ax-border bg-ax-surface/95 px-3 py-4 sm:px-5 xl:px-8">
      <div className="mx-auto flex max-w-[1100px] flex-wrap items-center gap-3">
        <p className="flex min-w-0 flex-1 items-center gap-2 text-sm text-ax-muted"><Lock aria-hidden className="size-4 flex-none" />{t("readOnly")}</p>
        <button type="button" className={primaryBtn} onClick={onTake}><UserCheck aria-hidden className="size-4" />{t("take")}</button>
      </div>
    </div>
  );
}

function OwnerDialog({ onAnswer }: { onAnswer: (yes: boolean) => void }) {
  const t = useTranslations("desk.workspace.owner");
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} aria-labelledby="owner-question" onCancel={(e) => { e.preventDefault(); onAnswer(false); }}
      className="m-auto w-[min(92vw,460px)] rounded-ax-xl border border-ax-border bg-ax-surface p-6 text-ax-text shadow-ax-pop backdrop:bg-black/60">
      <h2 id="owner-question" className="text-lg font-semibold">{t("question")}</h2>
      <p className="mt-2 text-sm text-ax-muted">{t("body")}</p>
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" className={secondaryBtn} onClick={() => onAnswer(false)}>{t("no")}</button>
        <button type="button" autoFocus className={primaryBtn} onClick={() => onAnswer(true)}>{t("yes")}</button>
      </div>
    </dialog>
  );
}

function Header({ ticket, people, teams, meId, readOnly, panelOpen, onPatch, onReload, notify, onTogglePanel, onNote }: {
  ticket: T; people: Person[]; teams: Team[]; meId: string; readOnly: boolean; panelOpen: boolean;
  onPatch: (change: Record<string, unknown>, key: string) => Promise<void>; onReload: () => Promise<void>;
  notify: (tone: "success" | "error", text: string) => void; onTogglePanel: () => void; onNote: () => void;
}) {
  const t = useTranslations("desk.workspace");
  const ts = useTranslations("desk.status");
  const tp = useTranslations("desk.priority");
  const router = useRouter();
  const now = useNow({ updateInterval: 60_000 });
  const sla = useSla(ticket);
  const tone = statusTone(ticket.status);
  const closed = ["resolved", "closed", "cancelled"].includes(ticket.status);
  const elapsed = (closed && ticket.resolvedAt ? Date.parse(ticket.resolvedAt) : now.getTime()) - Date.parse(ticket.createdAt);
  const copy = (text: string) => copyText(text).then((ok) => (ok ? notify("success", t("actions.copied")) : notify("error", t("actions.copyError"))));

  const toArticle = async () => {
    notify("success", t("actions.articleWorking"));
    try { router.push(`/knowledge/${(await api.post<{ id: string }>(`tickets/${ticket.id}/kb-draft`, {})).id}`); }
    catch (e) { notify("error", t(e instanceof ApiError && e.code === "ai_disabled" ? "actions.articleAiOff" : e instanceof ApiError && e.code === "ai_unavailable" ? "actions.articleAiDown" : e instanceof ApiError && e.code === "ai_quota" ? "actions.articleQuota" : "actions.articleError")); }
  };

  return (
    <header className="flex-none border-b border-ax-border bg-ax-surface/60 px-3 py-3 sm:px-5 xl:px-8">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <button type="button" onClick={() => (history.length > 1 ? router.back() : router.push("/tickets"))} aria-label={t("back")}
          className="grid size-9 flex-none place-items-center rounded-ax-sm border border-ax-border text-ax-muted transition-colors hover:bg-ax-surface-2 hover:text-ax-text">
          <ArrowLeft aria-hidden className="size-4" />
        </button>
        <div className="min-w-[14rem] flex-1">
          <h1 className="flex items-baseline gap-2.5 text-lg font-semibold leading-tight tracking-tight sm:text-xl">
            <span className="flex-none tabular-nums text-ax-muted">#{ticket.number}</span>
            <span className="min-w-0 truncate" title={ticket.subject}>{ticket.subject}</span>
          </h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
            <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-semibold ${tone.pill}`}>
              <span className={`size-1.5 rounded-full ${tone.dot}`} />{ts(ticket.status)}
            </span>
            <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-semibold ${PRIORITY_PILL[ticket.priority]}`}>
              <span className={`size-1.5 rounded-full ${PRIORITY_DOT[ticket.priority]}`} />{tp(ticket.priority)}
            </span>
            <span className="inline-flex items-center gap-1.5 text-ax-muted" title={t("elapsedHint")}>
              <Timer aria-hidden className="size-3.5" />{t("elapsed", { time: formatLeft(elapsed) })}
            </span>
            <span className={`inline-flex items-center gap-1.5 font-medium ${sla.tone}`}>
              <Hourglass aria-hidden className="size-3.5" />{t(`slaState.${sla.key}`)}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!readOnly && (
            <>
              <Menu label={t("actions.transfer")} width="w-72"
                trigger={<><Users aria-hidden className="size-4" /><span className="hidden lg:inline">{t("actions.transfer")}</span><ChevronDown aria-hidden className="size-3.5 text-ax-muted" /></>}
                header={<p className="px-2.5 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wider text-ax-subtle">{t("actions.toPerson")}</p>}
                items={[
                  ...(ticket.assigneeId !== meId ? [{ key: "me", label: t("manage.assignMe"), icon: UserCheck, onSelect: () => onPatch({ assigneeId: meId }, "assignee") }] : []),
                  ...people.filter((p) => p.identityId !== meId || ticket.assigneeId === meId).map((p) => ({ key: p.identityId, label: p.name, checked: p.identityId === ticket.assigneeId, icon: User,
                    onSelect: () => onPatch({ assigneeId: p.identityId }, "assignee") })),
                  ...(ticket.assigneeId ? [{ key: "none", label: t("manage.unassign"), icon: UserMinus, onSelect: () => onPatch({ assigneeId: null }, "assignee") }] : []),
                  ...(teams.length ? ["sep" as const, ...teams.map((x) => ({ key: `t${x.id}`, label: t("actions.toTeam", { name: x.name }), icon: Users, checked: x.id === ticket.teamId,
                    onSelect: () => onPatch({ teamId: x.id }, "team") }))] : []),
                ]} />
              <button type="button" className={secondaryBtn} onClick={onNote}>
                <NotebookPen aria-hidden className="size-4" /><span className="hidden lg:inline">{t("actions.note")}</span>
              </button>
              <Menu label={t("actions.more")} width="w-64"
                trigger={<><Ellipsis aria-hidden className="size-4" /><span className="hidden lg:inline">{t("actions.more")}</span></>}
                items={[
                  ...PRIORITIES.map((p: Priority) => ({
                    key: `p${p}`, checked: p === ticket.priority, icon: Flag, onSelect: () => onPatch({ priority: p }, "priority"),
                    label: <span className="inline-flex items-center gap-2">{t("actions.priorityTo")}<span className={`size-2 rounded-full ${PRIORITY_DOT[p]}`} />{tp(p)}</span>,
                  })),
                  "sep",
                  ...(!closed ? [{ key: "pending", label: t("actions.pending"), icon: PauseCircle, onSelect: () => onPatch({ status: "pending_customer" }, "status") },
                    { key: "vendor", label: t("actions.vendor"), icon: Hourglass, onSelect: () => onPatch({ status: "pending_vendor" }, "status") }] : []),
                  ...(ticket.status === "resolved" || ticket.status === "closed" ? [{ key: "article", label: t("actions.article"), icon: BookOpen, onSelect: () => { void toArticle(); } }] : []),
                  { key: "copy", label: t("actions.copyLink"), icon: Link2, onSelect: () => copy(location.href) },
                  { key: "copyn", label: t("actions.copyNumber"), icon: Copy, onSelect: () => copy(`#${ticket.number} ${ticket.subject}`) },
                  ...(ticket.client ? [{ key: "client", label: t("actions.openClient"), icon: Building2, onSelect: () => router.push(`/clients/${ticket.client!.id}`) }] : []),
                  { key: "reload", label: t("actions.reload"), icon: RefreshCw, onSelect: () => { void onReload(); } },
                ]} />
              {ticket.status === "resolved" && (
                <button type="button" className={secondaryBtn} onClick={() => onPatch({ status: "closed" }, "status")}>
                  <Lock aria-hidden className="size-4" />{t("actions.close")}
                </button>
              )}
              {closed ? (
                <button type="button" className={secondaryBtn} onClick={() => onPatch({ status: "open" }, "status")}>
                  <RefreshCw aria-hidden className="size-4" />{t("actions.reopen")}
                </button>
              ) : (
                <button type="button" onClick={() => onPatch({ status: "resolved" }, "status")}
                  className="inline-flex items-center gap-2 rounded-ax border border-ax-success/40 bg-ax-success/15 px-3 py-2 text-sm font-semibold text-ax-success transition-colors hover:bg-ax-success/25">
                  <CheckCircle2 aria-hidden className="size-4" />{t("actions.finish")}
                </button>
              )}
            </>
          )}
          <Link href={`/tickets/${ticket.id}/summary`} className={secondaryBtn} title={t("actions.summaryHint")}>
            <FileText aria-hidden className="size-4" /><span className="hidden lg:inline">{t("actions.summary")}</span>
          </Link>
          <button type="button" onClick={onTogglePanel} aria-label={t(panelOpen ? "closePanel" : "openPanel")} title={t(panelOpen ? "closePanel" : "openPanel")}
            className="grid size-9 place-items-center rounded-ax-sm border border-ax-border text-ax-muted transition-colors hover:bg-ax-surface-2 hover:text-ax-text">
            <PanelRightOpen aria-hidden className="size-4 xl:hidden" />
            {panelOpen ? <PanelRightClose aria-hidden className="hidden size-4 xl:block" /> : <PanelRightOpen aria-hidden className="hidden size-4 xl:block" />}
          </button>
        </div>
      </div>
    </header>
  );
}

/** Faixa de resumo: cliente, solicitante, categoria, tempo de SLA (barra) e situação do SLA. */
function Summary({ ticket }: { ticket: T }) {
  const t = useTranslations("desk.workspace.summary");
  const tw = useTranslations("desk.workspace");
  const format = useFormatter();
  const sla = useSla(ticket);
  const tt = useTranslations("desk.ticket");
  const cell = "flex min-w-[10.5rem] flex-1 items-center gap-2.5 px-4 py-2.5";
  return (
    <div className="hidden flex-none divide-x divide-ax-border overflow-x-auto border-b sm:flex border-ax-border bg-ax-bg/40 [scrollbar-width:none] xl:px-4">
      <Cell className={cell} icon={Building2} label={t("client")}>
        {ticket.client ? <Link href={`/clients/${ticket.client.id}`} className="truncate hover:text-ax-accent">{ticket.client.name}</Link> : <span className="text-ax-muted">{tw("noClient")}</span>}
      </Cell>
      <Cell className={cell} icon={User} label={t("requester")}>
        {ticket.contact ? <Link href={`/contacts/${ticket.contact.id}`} className="truncate hover:text-ax-accent">{ticket.contact.name}</Link> : <span className="text-ax-muted">{tw("noContact")}</span>}
      </Cell>
      {ticket.related && (
        <Cell className={cell} icon={Link2} label={tt("followUpOf")}>
          <Link href={`/tickets/${ticket.related.id}`} className="truncate hover:text-ax-accent" title={ticket.related.subject}>#{ticket.related.number} {ticket.related.subject}</Link>
        </Cell>
      )}
      {ticket.followUps.length > 0 && (
        <Cell className={cell} icon={Link2} label={tt("followUpIn")}>
          <span className="flex gap-2">{ticket.followUps.map((f) => <Link key={f.id} href={`/tickets/${f.id}`} className="hover:text-ax-accent" title={f.subject}>#{f.number}</Link>)}</span>
        </Cell>
      )}
      <Cell className={cell} icon={Shapes} label={t("category")}>
        {ticket.category ? <span className="line-clamp-2 whitespace-normal" title={ticket.category.name}>{ticket.category.name}</span> : <span className="text-ax-muted">{t("noCategory")}</span>}
      </Cell>
      <Cell className={`${cell} min-w-[13rem]`} icon={Hourglass} label={t("slaTime")}>
        {ticket.resolutionDueAt ? (
          <span className="block w-full">
            <span className={`flex items-baseline justify-between gap-2 tabular-nums ${sla.tone}`}>
              <span>{sla.key === "met" || sla.key === "missed" ? t("closedAt") : sla.left < 0 ? t("over", { time: formatLeft(sla.left) }) : t("left", { time: formatLeft(sla.left) })}</span>
              <span className="text-[11px] text-ax-subtle" title={format.dateTime(new Date(ticket.resolutionDueAt), { dateStyle: "short", timeStyle: "short" })}>
                {format.dateTime(new Date(ticket.resolutionDueAt), { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}
              </span>
            </span>
            <span className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-ax-surface-3" role="progressbar" aria-label={t("slaTime")}
              aria-valuenow={Math.round(Math.min(100, sla.pct))} aria-valuemin={0} aria-valuemax={100}>
              <span className={`block h-full rounded-full ${sla.bar}`} style={{ width: `${Math.max(2, Math.min(100, sla.pct))}%` }} />
            </span>
          </span>
        ) : <span className="text-ax-muted">{tw("slaState.none")}</span>}
      </Cell>
      <Cell className={cell} icon={FileText} label={t("slaStatus")}>
        <span className={`inline-flex items-center gap-1.5 font-medium ${sla.tone}`}>
          <span className={`size-2 rounded-full ${sla.bar}`} />{tw(`slaState.${sla.key}`)}
        </span>
      </Cell>
    </div>
  );
}

function Cell({ icon: Icon, label, children, className }: { icon: typeof Timer; label: string; children: ReactNode; className: string }) {
  return (
    <div className={className}>
      <Icon aria-hidden className="size-4 flex-none text-ax-muted" />
      <div className="min-w-0 flex-1">
        <p className="text-[11px] uppercase tracking-wider text-ax-subtle">{label}</p>
        <div className="flex min-w-0 text-sm font-medium">{children}</div>
      </div>
    </div>
  );
}

function LoadingState() {
  return (
    <main className="flex h-[calc(100dvh-3.5rem)] flex-col md:h-dvh" aria-busy="true">
      <div className="border-b border-ax-border px-5 py-4"><Skeleton className="h-6 w-2/3" /><Skeleton className="mt-2 h-4 w-1/3" /></div>
      <div className="border-b border-ax-border px-5 py-3"><Skeleton className="h-9 w-full" /></div>
      <div className="flex flex-1">
        <div className="flex-1 space-y-4 p-6">
          <Skeleton className="h-16 w-1/2 rounded-2xl" /><Skeleton className="ml-auto h-20 w-1/2 rounded-2xl" /><Skeleton className="h-14 w-2/5 rounded-2xl" />
        </div>
        <div className="hidden w-[25%] min-w-[340px] space-y-4 border-l border-ax-border p-4 xl:block"><Skeleton className="h-48 rounded-ax-xl" /><Skeleton className="h-56 rounded-ax-xl" /></div>
      </div>
    </main>
  );
}
