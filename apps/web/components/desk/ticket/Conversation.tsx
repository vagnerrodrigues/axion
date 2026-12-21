"use client";

import { ArrowDown, Check, CheckCheck, Clock3, Download, FileText, Lock, MessagesSquare, Trash2 } from "lucide-react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { Fragment, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Avatar, EmptyState } from "@/components/ui/primitives";
import { api, type Attachment, type Message, type TicketDetail, type TimeEntry } from "@/lib/desk/api";
import { formatDuration, parseDuration } from "@/lib/desk/duration";
import { parseIntake } from "@/lib/desk/intake";
import { IntakeSummary } from "../IntakeSummary";
import { clock, fieldCls, formatBytes, primaryBtn, RichText, Segmented, Spinner, usePopover } from "./parts";

type Item =
  | { kind: "opening"; at: string }
  | { kind: "message"; at: string; m: Message; entry?: TimeEntry }
  | { kind: "activity"; at: string; e: TimeEntry };

const hhmm = (min: number) => clock(min).replace(":", "h");
const dayKey = (iso: string) => { const d = new Date(iso); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };

/**
 * Conversa do chamado em formato de mensageiro: solicitante à esquerda (cinza), equipe à direita
 * (laranja), notas internas marcadas e privadas. O apontamento feito no mesmo envio aparece sob o
 * balão (ligado pela message_id), só para a equipe; o cliente nunca vê horas.
 */
export function Conversation({ ticket, meId, canManage, readOnly, notify, onChanged }: {
  ticket: TicketDetail; meId: string; canManage: boolean; readOnly?: boolean;
  notify: (tone: "success" | "error", text: string) => void; onChanged: () => Promise<void>;
}) {
  const t = useTranslations("desk.workspace.chat");
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const scroller = useRef<HTMLDivElement>(null);
  const [unseen, setUnseen] = useState(0);
  const intake = useMemo(() => parseIntake(ticket.description), [ticket.description]);

  const items = useMemo<Item[]>(() => {
    const out: Item[] = [];
    const byMessage = new Map(ticket.timeEntries.filter((e) => e.messageId).map((e) => [e.messageId!, e]));
    for (const m of ticket.messages) out.push({ kind: "message", at: m.createdAt, m, entry: byMessage.get(m.id) });
    const ids = new Set(ticket.messages.map((m) => m.id));
    for (const e of ticket.timeEntries) if (!e.messageId || !ids.has(e.messageId)) out.push({ kind: "activity", at: e.createdAt ?? `${e.workDate}T12:00:00`, e });
    out.sort((a, b) => a.at.localeCompare(b.at));
    // A abertura vem sempre primeiro, mesmo com nota gravada no mesmo instante (conversa com a IA).
    if (ticket.description) out.unshift({ kind: "opening", at: ticket.createdAt });
    return out;
  }, [ticket]);

  // Última mensagem pública da equipe que o cliente já viu: ela leva o "lida às".
  const readAt = ticket.requesterReadAt ? Date.parse(ticket.requesterReadAt) : 0;
  const lastRead = useMemo(() => {
    let id: string | null = null;
    for (const i of items) if (i.kind === "message" && i.m.visibility === "public" && i.m.authorType !== "contact" && Date.parse(i.m.createdAt) <= readAt) id = i.m.id;
    return id;
  }, [items, readAt]);

  // Rolagem: começa no fim; mensagem nova desce sozinha se você já está no fim (ou se foi você que enviou).
  const count = items.length;
  const prev = useRef(0);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const added = count - prev.current;
    const first = prev.current === 0;
    prev.current = count;
    if (first) { el.scrollTop = el.scrollHeight; return; }
    if (added <= 0) return;
    const last = items[items.length - 1];
    const mine = last?.kind === "message" ? last.m.authorId === meId : last?.kind === "activity" && last.e.identityId === meId;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 240;
    if (mine || nearBottom) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    else setUnseen((n) => n + added);
  }, [count, items, meId]);

  const dayLabel = (iso: string) => {
    const d = new Date(iso);
    const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((day(now) - day(d)) / 86_400_000);
    if (diff === 0) return t("today");
    if (diff === 1) return t("yesterday");
    return format.dateTime(d, { weekday: "long", day: "2-digit", month: "long", ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) });
  };
  const time = (iso: string) => format.dateTime(new Date(iso), { timeStyle: "short" });

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={scroller} role="log" aria-live="polite" aria-label={t("title")}
        onScroll={(e) => { const el = e.currentTarget; if (unseen && el.scrollHeight - el.scrollTop - el.clientHeight < 80) setUnseen(0); }}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-4 [scrollbar-width:thin] sm:px-5 xl:px-8">
        {items.length === 0 ? <EmptyState compact icon={MessagesSquare} title={t("empty")} body={t("emptyBody")} /> : (
          <ol className="mx-auto flex max-w-[1100px] flex-col gap-3">
            {items.map((i, idx) => {
              const sep = idx === 0 || dayKey(items[idx - 1]!.at) !== dayKey(i.at);
              return (
                <Fragment key={i.kind === "opening" ? "opening" : i.kind === "message" ? i.m.id : `a${i.e.id}`}>
                  {sep && (
                    <li role="separator" className="my-2 flex items-center gap-3 text-[11px] font-medium uppercase tracking-wider text-ax-subtle">
                      <span className="h-px flex-1 bg-ax-border" /><span className="first-letter:uppercase">{dayLabel(i.at)}</span><span className="h-px flex-1 bg-ax-border" />
                    </li>
                  )}
                  {i.kind === "opening" ? (
                    <Bubble side="left" name={ticket.contact?.name ?? t("requester")} time={time(i.at)} tag={t("opening")}>
                      {intake ? <IntakeSummary intake={intake} tone="plain" /> : <RichText text={ticket.description!} className="text-sm" />}
                    </Bubble>
                  ) : i.kind === "activity" ? (
                    <ActivityChip e={i.e} mine={i.e.identityId === meId} time={time(i.at)} ticketId={ticket.id}
                      canEdit={!readOnly && !i.e.locked && !i.e.invoicedAt && (i.e.identityId === meId || canManage)} notify={notify} onChanged={onChanged} />
                  ) : (
                    <MessageBubble m={i.m} entry={i.entry} ticketId={ticket.id} meId={meId} time={time(i.m.createdAt)}
                      read={i.m.visibility === "public" && i.m.authorType !== "contact" ? Date.parse(i.m.createdAt) <= readAt ? (i.m.id === lastRead ? "readAt" : "read") : "sent" : null}
                      readAtLabel={ticket.requesterReadAt ? time(ticket.requesterReadAt) : ""}
                      canEdit={!!i.entry && !readOnly && !i.entry.locked && !i.entry.invoicedAt && (i.entry.identityId === meId || canManage)}
                      notify={notify} onChanged={onChanged} />
                  )}
                </Fragment>
              );
            })}
          </ol>
        )}
      </div>
      {unseen > 0 && (
        <button type="button" onClick={() => { scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" }); setUnseen(0); }}
          className="ax-enter absolute bottom-3 left-1/2 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-ax-accent px-3 py-1.5 text-xs font-semibold text-ax-accent-contrast shadow-ax-accent">
          <ArrowDown aria-hidden className="size-3.5" />{t("newMessages", { n: unseen })}
        </button>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */

function Bubble({ side, name, avatarName, time, tag, internal, children, footer }: {
  side: "left" | "right"; name: string; avatarName?: string; time: string; tag?: string; internal?: boolean; children: React.ReactNode; footer?: React.ReactNode;
}) {
  const t = useTranslations("desk.workspace.chat");
  const right = side === "right";
  const tone = internal
    ? "border border-dashed border-ax-warning/55 bg-ax-warning/[0.07] text-ax-text rounded-tr-md"
    : right ? "bg-gradient-to-br from-ax-accent to-ax-accent-2 text-ax-accent-contrast shadow-ax-accent rounded-tr-md"
    : "border border-ax-info/35 bg-ax-info/[0.08] text-ax-text rounded-tl-md shadow-[inset_3px_0_0_var(--ax-info)]";
  return (
    <li className={`ax-enter relative flex items-start gap-2.5 has-[[role=dialog]]:z-20 ${right ? "flex-row-reverse" : ""}`}>
      <Avatar name={avatarName ?? name} size={32} />
      <div className={`flex min-w-0 max-w-[min(82%,760px)] flex-col ${right ? "items-end" : "items-start"}`}>
        <p className={`mb-1 flex flex-wrap items-center gap-x-2 text-xs ${right ? "flex-row-reverse" : ""}`}>
          <span className="font-semibold text-ax-text">{name}</span>
          <time className="tabular-nums text-ax-muted">{time}</time>
          {!right && <span className="rounded-full bg-ax-info/15 px-2 py-px text-[10px] font-semibold uppercase tracking-wide text-ax-info">{t("customer")}</span>}
          {tag && <span className="rounded-full bg-ax-surface-3 px-2 py-px text-[10px] font-medium uppercase tracking-wide text-ax-muted">{tag}</span>}
        </p>
        <div className={`max-w-full rounded-2xl px-4 py-2.5 ${tone}`}>
          {internal && (
            <p className="mb-1.5 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.12em] text-ax-warning">
              <Lock aria-hidden className="size-3" />{t("internalNote")}<span className="font-medium normal-case tracking-normal text-ax-warning/80">· {t("internalHint")}</span>
            </p>
          )}
          {children}
        </div>
        {footer}
      </div>
    </li>
  );
}

function MessageBubble({ m, entry, ticketId, meId, time, read, readAtLabel, canEdit, notify, onChanged }: {
  m: Message; entry?: TimeEntry; ticketId: string; meId: string; time: string;
  read: "sent" | "read" | "readAt" | null; readAtLabel: string; canEdit: boolean;
  notify: (tone: "success" | "error", text: string) => void; onChanged: () => Promise<void>;
}) {
  const t = useTranslations("desk.workspace.chat");
  const th = useTranslations("desk.workspace.history");
  const contact = m.authorType === "contact";
  const internal = m.visibility === "internal";
  const name = m.authorId === meId ? t("you") : m.authorName ?? th(`role.${m.authorType as "user"}`);
  const onAccent = !contact && !internal;

  const footer = !contact && (entry || read) ? (
    <div className="mt-1 flex flex-wrap items-center justify-end gap-x-2 gap-y-1 text-[11px] text-ax-muted">
      {entry && <EntryMeta entry={entry} ticketId={ticketId} canEdit={canEdit} notify={notify} onChanged={onChanged} mine={entry.identityId === meId} />}
      {entry && read && <span aria-hidden className="text-ax-subtle">|</span>}
      {read === "sent" && <span className="inline-flex items-center gap-1"><Check aria-hidden className="size-3.5" />{t("sent")}</span>}
      {read === "read" && <span className="inline-flex items-center gap-1 text-ax-info"><CheckCheck aria-hidden className="size-3.5" />{t("read")}</span>}
      {read === "readAt" && <span className="inline-flex items-center gap-1 text-ax-info" title={t("readAtHint")}><CheckCheck aria-hidden className="size-3.5" />{t("readAt", { time: readAtLabel })}</span>}
      {!read && internal && <span className="inline-flex items-center gap-1"><Lock aria-hidden className="size-3" />{t("private")}</span>}
    </div>
  ) : null;

  return (
    <Bubble side={contact ? "left" : "right"} name={name} avatarName={m.authorName ?? name} time={time} internal={internal} footer={footer}>
      <RichText text={m.body} onAccent={onAccent} className="text-sm" />
      {!!m.attachments?.length && (
        <ul className="mt-2 flex flex-col gap-1.5">
          {m.attachments.map((a) => <AttachmentRow key={a.id} a={a} href={api.url(`tickets/${ticketId}/attachments/${a.id}`)} onAccent={onAccent} />)}
        </ul>
      )}
    </Bubble>
  );
}

export function AttachmentRow({ a, href, onAccent }: { a: Attachment; href: string; onAccent?: boolean }) {
  const t = useTranslations("desk.workspace.chat");
  return (
    <li>
      <a href={href} download={a.fileName}
        className={`group flex min-w-[220px] max-w-sm items-center gap-2.5 rounded-xl px-3 py-2 text-xs transition-colors ${onAccent ? "bg-black/15 hover:bg-black/25" : "border border-ax-border bg-ax-bg hover:border-ax-border-strong"}`}>
        <span className={`grid size-8 flex-none place-items-center rounded-lg ${onAccent ? "bg-black/15" : "bg-ax-surface-3 text-ax-muted"}`}><FileText aria-hidden className="size-4" /></span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{a.fileName}</span>
          <span className={onAccent ? "opacity-75" : "text-ax-subtle"}>{formatBytes(a.sizeBytes)}</span>
        </span>
        <span className={`inline-flex flex-none items-center gap-1 font-medium ${onAccent ? "" : "text-ax-accent"}`}><Download aria-hidden className="size-3.5" />{t("download")}</span>
      </a>
    </li>
  );
}

/** "◷ Apontamento: 00h30 | Faturável" — clique abre detalhes e edição (quem apontou ou gestor). */
function EntryMeta({ entry, ticketId, canEdit, mine, notify, onChanged, align = "right" }: {
  entry: TimeEntry; ticketId: string; canEdit: boolean; mine: boolean; align?: "left" | "right" | "center";
  notify: (tone: "success" | "error", text: string) => void; onChanged: () => Promise<void>;
}) {
  const t = useTranslations("desk.workspace.chat");
  const [popOpen, setPopOpen, popRef] = usePopover();
  const [below, setBelow] = useState(false);
  return (
    <div ref={popRef} className="relative">
      <button type="button" onClick={(e) => {
          // Abre para baixo quando não há espaço acima dentro da conversa (o painel rola e cortaria o popover).
          const top = e.currentTarget.closest("[role=log]")?.getBoundingClientRect().top ?? 0;
          setBelow(e.currentTarget.getBoundingClientRect().top - top < 340); setPopOpen((o) => !o);
        }} aria-expanded={popOpen} aria-haspopup="dialog"
        className="inline-flex items-center gap-1.5 rounded-full px-1.5 py-0.5 transition-colors hover:bg-ax-surface-2 hover:text-ax-text">
        <Clock3 aria-hidden className="size-3.5 text-ax-accent" />
        <span>{t("entry")}: <b className="font-semibold tabular-nums text-ax-text">{hhmm(entry.minutes)}</b></span>
        <span aria-hidden className="text-ax-subtle">|</span>
        <span className={entry.billable ? "text-ax-success" : ""}>{t(entry.billable ? "billable" : "nonBillable")}</span>
      </button>
      {popOpen && <EntryPopover entry={entry} ticketId={ticketId} canEdit={canEdit} mine={mine} align={align} below={below} notify={notify}
        onClose={() => setPopOpen(false)} onChanged={onChanged} />}
    </div>
  );
}

function EntryPopover({ entry, ticketId, canEdit, mine, align, below, notify, onClose, onChanged }: {
  entry: TimeEntry; ticketId: string; canEdit: boolean; mine: boolean; align: "left" | "right" | "center"; below: boolean;
  notify: (tone: "success" | "error", text: string) => void; onClose: () => void; onChanged: () => Promise<void>;
}) {
  const t = useTranslations("desk.workspace.chat");
  const te = useTranslations("desk.workspace.entries");
  const format = useFormatter();
  const [time, setTime] = useState(clock(entry.minutes));
  const [billable, setBillable] = useState(entry.billable ? "yes" : "no");
  const [busy, setBusy] = useState<"save" | "del" | null>(null);
  const [confirm, setConfirm] = useState(false);
  const minutes = parseDuration(time);
  const changed = minutes !== entry.minutes || (billable === "yes") !== entry.billable;
  const errorText = (e: unknown) => {
    const code = (e as { code?: string }).code;
    return te(code === "period_closed" ? "periodClosed" : code === "forbidden_role" ? "forbidden" : "error");
  };
  async function save() {
    if (minutes === null) return;
    setBusy("save");
    try { await api.patch(`tickets/${ticketId}/time-entries/${entry.id}`, { minutes, billable: billable === "yes" }); notify("success", te("updated")); onClose(); await onChanged(); }
    catch (e) { notify("error", errorText(e)); }
    finally { setBusy(null); }
  }
  async function remove() {
    setBusy("del");
    try { await api.del(`tickets/${ticketId}/time-entries/${entry.id}`); notify("success", te("deleted")); onClose(); await onChanged(); }
    catch (e) { notify("error", errorText(e)); }
    finally { setBusy(null); }
  }
  const pos = align === "left" ? "left-0" : align === "center" ? "left-1/2 -translate-x-1/2" : "right-0";
  return (
    <div role="dialog" aria-label={t("entryDetails")}
      className={`ax-enter absolute z-30 w-72 ${below ? "top-full mt-2" : "bottom-full mb-2"} rounded-ax-lg border border-ax-border bg-ax-surface p-3.5 text-left text-xs text-ax-text shadow-ax-pop ${pos}`}>
      <p className="text-sm font-semibold">{t("entryDetails")}</p>
      <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-ax-muted">
        <dt>{t("by")}</dt><dd className="truncate text-ax-text">{mine ? t("you") : entry.authorName ?? "—"}</dd>
        <dt>{t("workDate")}</dt><dd className="text-ax-text">{format.dateTime(new Date(`${entry.workDate}T12:00:00`), { dateStyle: "medium" })}</dd>
        <dt>{t("duration")}</dt><dd className="text-ax-text">{formatDuration(entry.minutes)}</dd>
        {entry.createdAt && <><dt>{t("loggedAt")}</dt><dd className="text-ax-text">{format.dateTime(new Date(entry.createdAt), { dateStyle: "short", timeStyle: "short" })}</dd></>}
      </dl>
      {canEdit ? (
        <form className="mt-3 space-y-2.5 border-t border-ax-border pt-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <label className="flex items-center justify-between gap-3">
            <span className="text-ax-muted">{t("duration")}</span>
            <input value={time} onChange={(e) => setTime(e.target.value)} aria-invalid={minutes === null} autoFocus
              className={`${fieldCls} w-24 py-1.5 text-center tabular-nums ${minutes === null ? "border-ax-danger/60" : ""}`} />
          </label>
          <Segmented size="sm" label={te("billing")} value={billable} onChange={setBillable}
            options={[{ value: "yes", label: t("billable") }, { value: "no", label: t("nonBillable"), tone: "neutral" }]} />
          <div className="flex items-center justify-between gap-2 pt-1">
            {confirm ? (
              <button type="button" onClick={remove} disabled={!!busy} className="rounded-ax-sm bg-ax-danger/15 px-2 py-1.5 font-medium text-ax-danger hover:bg-ax-danger/25">
                {busy === "del" ? <Spinner className="size-3.5" /> : te("confirmDelete")}
              </button>
            ) : (
              <button type="button" onClick={() => setConfirm(true)} className="inline-flex items-center gap-1 text-ax-muted hover:text-ax-danger">
                <Trash2 aria-hidden className="size-3.5" />{t("removeEntry")}
              </button>
            )}
            <button type="submit" className={`${primaryBtn} px-3 py-1.5 text-xs`} disabled={!changed || minutes === null || !!busy}>
              {busy === "save" ? <Spinner className="size-3.5" /> : te("save")}
            </button>
          </div>
          <p className="text-[11px] text-ax-subtle">{t("editHint")}</p>
        </form>
      ) : (
        <p className="mt-3 border-t border-ax-border pt-3 text-ax-subtle">{entry.locked || entry.invoicedAt ? te("lockedHint") : t("noPermission")}</p>
      )}
    </div>
  );
}

/** Apontamento sem mensagem (registrado só como horas): linha central discreta. */
function ActivityChip({ e, mine, time, ticketId, canEdit, notify, onChanged }: {
  e: TimeEntry; mine: boolean; time: string; ticketId: string; canEdit: boolean;
  notify: (tone: "success" | "error", text: string) => void; onChanged: () => Promise<void>;
}) {
  const t = useTranslations("desk.workspace.chat");
  return (
    <li className="ax-enter relative flex justify-center has-[[role=dialog]]:z-20">
      <div className="flex max-w-[min(92%,640px)] flex-col items-center gap-1 rounded-ax-lg border border-ax-border bg-ax-surface/60 px-3.5 py-2 text-center text-xs text-ax-muted">
        <p>
          {t.rich("activity", { name: mine ? t("you") : e.authorName ?? "—", b: (c) => <b className="font-semibold text-ax-text">{c}</b> })}
          <span className="ml-1.5 tabular-nums text-ax-subtle">{time}</span>
        </p>
        {e.description && <p className="line-clamp-3 text-ax-text/90">{e.description}</p>}
        <EntryMeta entry={e} ticketId={ticketId} canEdit={canEdit} mine={mine} align="center" notify={notify} onChanged={onChanged} />
      </div>
    </li>
  );
}
