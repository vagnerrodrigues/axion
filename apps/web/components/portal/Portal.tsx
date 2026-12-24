"use client";

import { ArrowLeft, LayoutGrid, LogOut, ChevronDown, Lock, MessagesSquare, Paperclip, Plus, X, Sparkles, SquarePen, UserRound } from "lucide-react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { Fragment, useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { AssistantPanel } from "@/components/assistant/AssistantPanel";
import { usePortalAi } from "@/components/desk/AppShell";
import { btn, card, Empty, ghostBtn, input, PriorityBadge, StatusBadge } from "@/components/desk/ui";
import { CaseRows, type CaseRow, type OpenProcess } from "@/components/requests/Requests";
import { FieldInput, readAnswers } from "@/components/itsm/Catalog";
import { AxionLogo } from "@/components/shell/AxionLogo";
import { LocaleSegment } from "@/components/shell/Sidebar";
import { Avatar, EmptyState } from "@/components/ui/primitives";
import { IntakeSummary } from "@/components/desk/IntakeSummary";
import { AttachmentList } from "@/components/desk/ticket/Attachments";
import { RichText } from "@/components/desk/ticket/parts";
import { parseIntake } from "@/lib/desk/intake";
import { formatBytes, iconBtn } from "@/components/desk/ticket/parts";
import { MAX_BYTES, MAX_FILES } from "@/components/desk/ticket/useUploads";
import { pastedFiles } from "@/lib/desk/paste";
import { TicketComposer } from "./TicketComposer";
import { useCovered } from "./useCovered";
import { Link, usePathname, useRouter } from "@/i18n/navigation";
import { DATA_CHANGED } from "@/lib/assistant/api";
import type { Me } from "@/lib/auth/adapter";
import { api, ApiError, type Attachment, type Priority, type Status } from "@/lib/desk/api";
import type { CatalogField } from "@/lib/itsm";

interface PortalRow { id: string; number: number; subject: string; status: Status; priority: Priority; createdAt: string; updatedAt: string }
interface PortalTicket extends PortalRow {
  /** Até quando o próprio cliente pode reabrir; null = não pode (mais). */
  reopenUntil: string | null;
  description: string | null; approvalStatus: "none" | "pending" | "approved" | "rejected";
  catalog: { name: string; fields: { key: string; label: string; type: string }[]; answers: Record<string, unknown> | null } | null;
  messages: { id: string; body: string; createdAt: string; mine: boolean; author: string | null; authorType: string; attachments: Attachment[] }[];
}
interface PortalItem { id: string; name: string; description: string | null; fields: CatalogField[]; requiresApproval: boolean }
/** Altura do cabeçalho fixo do portal, com folga (px). */
const HEADER = 110;
const CLOSED: Status[] = ["resolved", "closed", "cancelled"];

/** Moldura do portal do cliente: barra superior simples, sem a navegação da equipe. */
export function PortalShell({ me, onSignOut, onAssistant, assistantOpen, children }:
  { me: Me; onSignOut: () => void; onAssistant?: () => void; assistantOpen?: boolean; children: ReactNode }) {
  const t = useTranslations("portal");
  const tas = useTranslations("assistant");
  const pathname = usePathname();
  const nav = [
    { href: "/portal", label: t("nav.tickets"), active: pathname === "/portal" || pathname.startsWith("/portal/tickets") || (pathname.startsWith("/portal/requests") && !pathname.startsWith("/portal/requests/new")) },
    { href: "/portal/new", label: t("nav.new"), active: pathname.startsWith("/portal/new") },
    { href: "/portal/catalog", label: t("nav.catalog"), active: pathname.startsWith("/portal/catalog") || pathname.startsWith("/portal/requests/new") },
  ];
  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-40 border-b border-ax-border bg-ax-sidebar/90 backdrop-blur">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
          <Link href="/portal" className="flex items-center gap-3"><AxionLogo size={22} />
            <span className="hidden text-sm text-ax-muted sm:inline">{me.tenant?.name}</span></Link>
          <nav aria-label={t("nav.label")} className="flex gap-1 text-sm">
            {nav.map((n) => (
              <Link key={n.href} href={n.href} aria-current={n.active ? "page" : undefined}
                className={`rounded-ax-sm px-3 py-1.5 ${n.active ? "bg-ax-surface-2 text-ax-text" : "text-ax-muted hover:text-ax-text"}`}>{n.label}</Link>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-3">
            {onAssistant && (
              <button type="button" onClick={onAssistant} aria-expanded={assistantOpen} title="Ctrl J"
                className="inline-flex h-9 items-center gap-2 whitespace-nowrap rounded-ax border border-ax-accent/40 bg-ax-accent/10 px-3 text-sm font-medium transition-colors duration-150 hover:bg-ax-accent/20">
                <Sparkles aria-hidden className="size-4 text-ax-accent" />{tas("open")}
              </button>
            )}
            <span className="hidden text-sm md:inline">{me.identity.name}</span>
            <LocaleSegment />
            <button type="button" onClick={onSignOut} className="flex items-center gap-1.5 text-sm text-ax-muted hover:text-ax-text">
              <LogOut className="size-4" aria-hidden />{t("signOut")}</button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-8">{children}</main>
    </div>
  );
}

const Title = ({ children, actions }: { children: ReactNode; actions?: ReactNode }) => (
  <div className="mb-6 flex flex-wrap items-center justify-between gap-3"><h1 className="text-2xl font-semibold tracking-tight">{children}</h1>{actions}</div>
);

export function PortalHome() {
  const t = useTranslations("portal");
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const [rows, setRows] = useState<PortalRow[] | null>(null);
  const [cases, setCases] = useState<CaseRow[]>([]);
  const [company, setCompany] = useState<string | null>(null);
  useEffect(() => {
    let a = true;
    const load = () => api.get<PortalRow[]>("portal/tickets").then((r) => a && setRows(r), () => a && setRows((p) => p ?? []));
    void load();
    addEventListener(DATA_CHANGED, load);
    api.get<CaseRow[]>("portal/cases").then((r) => a && setCases(r), () => {});
    api.get<{ contact: { clientName: string } | null }>("portal/me").then((r) => a && setCompany(r.contact?.clientName ?? null), () => {});
    return () => { a = false; removeEventListener(DATA_CHANGED, load); };
  }, []);
  const open = rows?.filter((r) => !CLOSED.includes(r.status)) ?? [];
  const done = rows?.filter((r) => CLOSED.includes(r.status)) ?? [];
  return (
    <>
      <Title actions={<Link href="/portal/new" className={`${btn} inline-flex items-center gap-1.5`}><Plus className="size-4" aria-hidden />{t("nav.new")}</Link>}>
        {t("home.title")}
      </Title>
      {company && <p className="-mt-4 mb-6 text-sm text-ax-muted">{t("home.company", { name: company })}</p>}
      {cases.length > 0 && <CaseRows rows={cases} />}
      {!rows ? <Empty>{t("loading")}</Empty> : rows.length === 0 ? cases.length === 0 && (
        <div className={card}><EmptyState icon={LayoutGrid} title={t("home.empty")} body={t("home.emptyBody")} /></div>
      ) : (
        <div className="space-y-8">
          {[{ k: "open", list: open }, { k: "done", list: done }].filter((g) => g.list.length).map((g) => (
            <section key={g.k} aria-label={t(`home.${g.k as "open"}`)}>
              <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-ax-muted">{t(`home.${g.k as "open"}`)} · {g.list.length}</h2>
              <ul className={`${card} divide-y divide-ax-border`}>
                {g.list.map((r) => (
                  <li key={r.id}>
                    <Link href={`/portal/tickets/${r.id}`} className="flex flex-wrap items-center gap-3 px-4 py-3 hover:bg-ax-surface-2">
                      <span className="text-ax-muted">#{r.number}</span>
                      <span className="min-w-0 flex-1 truncate font-medium">{r.subject}</span>
                      <span className="hidden text-xs text-ax-muted sm:inline">{t("home.updated", { date: format.relativeTime(new Date(r.updatedAt), now) })}</span>
                      <StatusBadge s={r.status} />
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </>
  );
}

/** Abertura como atendimento em conversa. Com a IA desligada, a tela é o próprio formulário. */
export function PortalNew() {
  const t = useTranslations("portal");
  const ai = usePortalAi();
  if (ai === null) return <Empty>{t("loading")}</Empty>;
  if (!ai) return <PortalNewForm />;
  return (
    <>
      <Title actions={<Link href="/portal/new/manual" className={`${ghostBtn} inline-flex items-center gap-1.5`}><SquarePen className="size-4" aria-hidden />{t("new.manual")}</Link>}>{t("new.title")}</Title>
      <p className="-mt-4 mb-5 text-sm text-ax-muted">{t("new.chatLead")}</p>
      <AssistantPanel audience="portal" inline open />
    </>
  );
}

export function PortalNewForm() {
  const ai = usePortalAi();
  const t = useTranslations("portal");
  const tp = useTranslations("desk.priority");
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  /** Chamado aberto, mas com arquivo que não subiu: a pessoa precisa saber antes de sair daqui. */
  const [partial, setPartial] = useState<{ id: string; number: number; names: string } | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  function add(list: File[]) {
    const fit = list.filter((f) => f.size <= MAX_BYTES);
    const room = MAX_FILES - files.length;
    setError(fit.length < list.length ? `${list.find((f) => f.size > MAX_BYTES)!.name}: ${t("ticket.tooLarge")}` : fit.length > room ? t("ticket.tooMany", { n: MAX_FILES }) : null);
    setFiles([...files, ...fit.slice(0, room)]);
  }
  /** O anexo precisa do chamado para existir: abre, sobe os arquivos e os entrega na primeira mensagem. */
  async function attach(id: string) {
    const failed: string[] = [], ids: string[] = [];
    for (const f of files) {
      try { ids.push((await api.upload<Attachment>(`portal/tickets/${id}/attachments?name=${encodeURIComponent(f.name)}`, f)).id); }
      catch { failed.push(f.name); }
    }
    if (ids.length) await api.post(`portal/tickets/${id}/messages`, { attachmentIds: ids }).catch(() => failed.splice(0, failed.length, ...files.map((f) => f.name)));
    return failed;
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true); setError(null);
    try {
      const r = await api.post<{ id: string; number: number }>("portal/tickets", {
        subject: String(f.get("subject") ?? ""), description: String(f.get("description") ?? "") || undefined, priority: String(f.get("priority")),
      });
      const failed = await attach(r.id);
      if (failed.length) setPartial({ ...r, names: failed.join(", ") });
      else router.push(`/portal/tickets/${r.id}`);
    } catch { setError(t("error")); setBusy(false); }
  }
  if (partial) return (
    <div role="alert" className={`${card} grid gap-4 p-5`}>
      <p>{t("new.partial", { number: partial.number, names: partial.names })}</p>
      <div><Link href={`/portal/tickets/${partial.id}`} className={btn}>{t("new.partialLink")}</Link></div>
    </div>
  );
  return (
    <>
      <Title actions={ai && <Link href="/portal/new" className={`${ghostBtn} inline-flex items-center gap-1.5`}><Sparkles className="size-4 text-ax-accent" aria-hidden />{t("new.chat")}</Link>}>{t("new.title")}</Title>
      <p className="-mt-4 mb-6 text-sm text-ax-muted">{t("new.lead")} <Link href="/portal/catalog" className="text-ax-accent hover:underline">{t("new.catalogLink")}</Link></p>
      <form onSubmit={submit} className={`${card} grid gap-4 p-5`}
        onPaste={(e) => { const pasted = pastedFiles(e.clipboardData); if (pasted.length) { e.preventDefault(); add(pasted); } }}
        onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); }}
        onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); add([...e.dataTransfer.files]); } }}>
        <label className="grid gap-1 text-sm">{t("new.subject")}<input className={input} name="subject" required minLength={3} maxLength={300} /></label>
        <label className="grid gap-1 text-sm">{t("new.description")}
          <textarea className={`${input} min-h-40`} name="description" maxLength={50_000} placeholder={t("new.descriptionHint")} /></label>
        <label className="grid max-w-xs gap-1 text-sm">{t("new.priority")}
          <select className={input} name="priority" defaultValue="medium">
            {(["low", "medium", "high"] as const).map((p) => <option key={p} value={p}>{tp(p)}</option>)}
          </select>
        </label>
        <fieldset className="grid gap-2 text-sm"><legend className="mb-1">{t("new.files")}</legend>
          <input ref={picker} type="file" multiple hidden aria-label={t("new.attach")} onChange={(e) => { add([...(e.target.files ?? [])]); e.target.value = ""; }} />
          {files.length > 0 && (
            <ul className="flex flex-wrap gap-2">
              {files.map((f, i) => (
                <li key={`${f.name}-${i}`} className="inline-flex max-w-72 items-center gap-2 rounded-ax-sm border border-ax-border bg-ax-surface-2 px-2 py-1 text-xs">
                  <Paperclip aria-hidden className="size-3.5 flex-none" /><span className="truncate">{f.name}</span>
                  <span className="flex-none text-ax-subtle">{formatBytes(f.size)}</span>
                  <button type="button" disabled={busy} aria-label={t("ticket.removeFile", { name: f.name })} onClick={() => setFiles(files.filter((_, j) => j !== i))}
                    className={`${iconBtn} size-5!`}><X aria-hidden className="size-3.5" /></button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className={`${ghostBtn} inline-flex items-center gap-1.5`} disabled={busy || files.length >= MAX_FILES} onClick={() => picker.current?.click()}>
              <Paperclip aria-hidden className="size-4" />{t("new.attach")}</button>
            <span className="text-xs text-ax-muted">{t("new.attachHint", { n: MAX_FILES })}</span>
          </div>
        </fieldset>
        {error && <p role="alert" className="text-sm text-ax-danger">{error}</p>}
        <div><button className={btn} type="submit" disabled={busy}>{t(busy ? "new.sending" : "new.send")}</button></div>
      </form>
    </>
  );
}

export function PortalTicketView({ id }: { id: string }) {
  const t = useTranslations("portal");
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const [tk, setTk] = useState<PortalTicket | null>(null);
  const [missing, setMissing] = useState(false);
  /** Pedido aberto ou recolhido; null segue o padrão: recolhe quando a conversa começa. */
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const talk = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const newest = tk?.messages.at(-1)?.id ?? "";
  const older = useCovered(list, box, `${newest} ${tk?.status}`);
  // Tela baixa: se a mais recente não cabe acima da caixa, a tela já abre (ou desce) na conversa.
  useEffect(() => {
    const li = list.current?.querySelector("li:not([role=separator])"), top = talk.current?.getBoundingClientRect().top ?? 0;
    if (li && box.current && top > HEADER && li.getBoundingClientRect().bottom > box.current.getBoundingClientRect().top) talk.current?.scrollIntoView({ block: "start" });
  }, [newest]);
  const load = useCallback(() => api.get<PortalTicket>(`portal/tickets/${id}`).then(setTk, () => setMissing(true)), [id]);
  useEffect(() => {
    let a = true;
    api.get<PortalTicket>(`portal/tickets/${id}`).then((r) => a && setTk(r), () => a && setMissing(true));
    addEventListener(DATA_CHANGED, load); // resposta enviada pelo assistente
    // A resposta da equipe aparece sem recarregar: consulta leve a cada 20s com a aba visível.
    const timer = setInterval(() => { if (document.visibilityState === "visible") api.get<PortalTicket>(`portal/tickets/${id}`).then((r) => a && setTk(r), () => {}); }, 20_000);
    return () => { a = false; clearInterval(timer); removeEventListener(DATA_CHANGED, load); };
  }, [id, load]);
  // Quem envia vê a própria mensagem: a mais recente fica no alto da conversa.
  async function sent() {
    await load();
    const el = talk.current;
    if (el && el.getBoundingClientRect().top < HEADER) el.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  if (!tk) return <Empty>{missing ? t("ticket.notFound") : t("loading")}</Empty>;
  const when = (d: string) => format.dateTime(new Date(d), { dateStyle: "short", timeStyle: "short" });
  const time = (d: string) => format.dateTime(new Date(d), { timeStyle: "short" });
  const dayLabel = (iso: string) => {
    const d = new Date(iso);
    const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((day(now) - day(d)) / 86_400_000);
    return diff === 0 ? t("ticket.today") : diff === 1 ? t("ticket.yesterday") : format.dateTime(d, { day: "2-digit", month: "long", year: "numeric" });
  };
  const show = (v: unknown) => (typeof v === "boolean" ? (v ? t("yes") : t("no")) : String(v ?? "—"));
  const canReply = tk.status !== "closed" && tk.status !== "cancelled";
  const intake = parseIntake(tk.description);
  const teamName = (m: PortalTicket["messages"][number]) => m.authorType === "agent" ? t("ticket.assistant") : m.author ?? t("ticket.team");
  const messages = [...tk.messages].reverse(); // a mais recente primeiro
  const open = expanded ?? messages.length === 0;
  return (
    // Ocupa a altura da tela (menos cabeçalho e margens) para a caixa de mensagem ficar sempre no rodapé.
    <div className="mx-auto -mb-8 flex min-h-[calc(100dvh-6rem)] max-w-4xl flex-col">
      <Link href="/portal" className="mb-4 inline-flex items-center gap-1.5 self-start text-sm text-ax-muted hover:text-ax-text"><ArrowLeft className="size-4" aria-hidden />{t("ticket.back")}</Link>
      <Title actions={<div className="flex items-center gap-2"><PriorityBadge p={tk.priority} /><StatusBadge s={tk.status} /></div>}>
        <span className="text-ax-muted">#{tk.number}</span> {tk.subject}
      </Title>
      <p className="-mt-4 mb-6 text-sm text-ax-muted">{t("ticket.opened", { date: when(tk.createdAt) })}</p>
      {tk.approvalStatus === "pending" && <p className="mb-4 rounded-ax bg-ax-warning/10 px-3 py-2 text-sm text-ax-warning">{t("ticket.awaitingApproval")}</p>}
      {tk.approvalStatus === "rejected" && <p className="mb-4 rounded-ax bg-ax-danger/10 px-3 py-2 text-sm text-ax-danger">{t("ticket.rejected")}</p>}

      {/* O que o cliente pediu: destacado, com a borda laranja do lado de quem escreveu. */}
      <section aria-label={t("ticket.yourRequest")} className={`${card} border-l-4 border-l-ax-accent ${open ? "p-5" : "px-5 py-3"}`}>
        <header className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="inline-flex items-center gap-2 font-semibold uppercase tracking-wider text-ax-accent"><UserRound aria-hidden className="size-3.5" />{t("ticket.yourRequest")}</span>
          <span className="flex items-center gap-3">
            <time className="text-ax-muted" dateTime={tk.createdAt}>{when(tk.createdAt)}</time>
            {messages.length > 0 && (
              <button type="button" aria-expanded={open} aria-controls="portal-request" onClick={() => setExpanded(!open)} className="inline-flex items-center gap-1 text-ax-muted hover:text-ax-text">
                {t(open ? "ticket.hideRequest" : "ticket.showRequest")}<ChevronDown aria-hidden className={`size-3.5 transition-transform ${open ? "rotate-180" : ""}`} />
              </button>
            )}
          </span>
        </header>
        <div id="portal-request" hidden={!open} className="mt-3">
          {tk.catalog && (
            <dl className="mb-3 grid gap-3 text-sm sm:grid-cols-2">
              <div className="font-semibold sm:col-span-2">{t("ticket.request", { name: tk.catalog.name })}</div>
              {tk.catalog.fields.map((f) => <div key={f.key}><dt className="text-xs text-ax-muted">{f.label}</dt><dd>{show(tk.catalog!.answers?.[f.key])}</dd></div>)}
            </dl>
          )}
          {intake ? <IntakeSummary intake={intake} /> : tk.description ? <p className="whitespace-pre-wrap text-sm leading-relaxed">{tk.description}</p> : null}
        </div>
      </section>

      <h2 ref={talk} className="mb-3 mt-6 flex scroll-mt-36 sm:scroll-mt-28 items-center gap-2 text-sm font-semibold text-ax-muted"><MessagesSquare aria-hidden className="size-4" />{t("ticket.conversation")}</h2>
      {messages.length === 0 ? (
        <p className="rounded-ax-lg border border-dashed border-ax-border px-4 py-6 text-center text-sm text-ax-muted">{t("ticket.noReplies")}</p>
      ) : (
        <ol ref={list} aria-live="polite" className="flex flex-col gap-4 *:transition-opacity *:duration-150 *:data-covered:not-focus-within:opacity-0">
          {messages.map((m, i) => {
            const sep = i === 0 || new Date(messages[i - 1]!.createdAt).toDateString() !== new Date(m.createdAt).toDateString();
            return (
              <Fragment key={m.id}>
                {sep && (
                  <li role="separator" className="flex items-center gap-3 text-[11px] font-medium uppercase tracking-wider text-ax-subtle">
                    <span className="h-px flex-1 bg-ax-border" />{dayLabel(m.createdAt)}<span className="h-px flex-1 bg-ax-border" />
                  </li>
                )}
                {m.mine ? (
                  <li className="flex flex-col items-end">
                    <p className="mb-1 text-xs text-ax-muted"><span className="font-semibold text-ax-text">{t("ticket.you")}</span> · <time dateTime={m.createdAt}>{time(m.createdAt)}</time></p>
                    <div className="max-w-[85%] rounded-2xl rounded-tr-md bg-gradient-to-br from-ax-accent to-ax-accent-2 px-4 py-2.5 text-sm text-ax-accent-contrast shadow-ax-accent">
                      {m.body && <RichText text={m.body} onAccent />}
                      <AttachmentList items={m.attachments} path={`portal/tickets/${id}`} onAccent className={m.body ? "mt-2" : ""} />
                    </div>
                  </li>
                ) : (
                  <li className="flex items-start gap-3">
                    {m.authorType === "agent"
                      ? <span className="grid size-9 flex-none place-items-center rounded-full border border-ax-accent/40 bg-ax-accent/10 text-ax-accent"><Sparkles aria-hidden className="size-4" /></span>
                      : <Avatar name={teamName(m)} size={36} />}
                    <div className="flex max-w-[85%] flex-col items-start">
                      <p className="mb-1 text-xs text-ax-muted">
                        <span className="font-semibold text-ax-text">{teamName(m)}</span>
                        {m.author && <span> · {t("ticket.team")}</span>} · <time dateTime={m.createdAt}>{time(m.createdAt)}</time>
                      </p>
                      <div className="rounded-2xl rounded-tl-md border border-ax-border bg-ax-surface-2 px-4 py-2.5 text-sm">
                        {m.body && <RichText text={m.body} />}
                        <AttachmentList items={m.attachments} path={`portal/tickets/${id}`} className={m.body ? "mt-2" : ""} />
                      </div>
                    </div>
                  </li>
                )}
              </Fragment>
            );
          })}
        </ol>
      )}

      {canReply
        ? <TicketComposer ticketId={id} resolved={tk.status === "resolved"} onSent={sent} box={box} older={older} />
        : <ClosedNotice id={id} ticket={tk} onReopened={sent} />}
    </div>
  );
}

/** No lugar da caixa de mensagem: diz que o chamado está travado e, dentro do prazo, deixa o cliente reabrir com o motivo. */
function ClosedNotice({ id, ticket, onReopened }: { id: string; ticket: PortalTicket; onReopened: () => Promise<void> }) {
  const t = useTranslations("portal");
  const format = useFormatter();
  const [reason, setReason] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      await api.post(`portal/tickets/${id}/reopen`, { reason });
      await onReopened();
    } catch (err) {
      setError(t(err instanceof ApiError && err.code === "reopen_expired" ? "ticket.reopenExpired" : "error"));
      setBusy(false);
    }
  }
  return (
    <section className="sticky bottom-0 z-20 -mx-1 mt-auto bg-gradient-to-t from-ax-bg from-85% to-transparent px-1 pb-4 pt-6">
      <form onSubmit={submit} className={`${card} grid gap-3 p-4 text-sm`}>
        <p role="status" className="flex items-start gap-2 text-ax-muted"><Lock aria-hidden className="mt-0.5 size-4 flex-none" />
          {ticket.status === "cancelled" ? t("ticket.cancelled") : ticket.reopenUntil
            ? t("ticket.closedReopen", { date: format.dateTime(new Date(ticket.reopenUntil), { dateStyle: "short", timeStyle: "short" }) }) : t("ticket.closed")}</p>
        {reason !== null && (
          <label className="grid gap-1">{t("ticket.reopenReason")}
            <textarea autoFocus className={`${input} min-h-20`} value={reason} minLength={3} maxLength={50_000} required onChange={(e) => setReason(e.target.value)} /></label>
        )}
        {error && <p role="alert" className="text-ax-danger">{error}</p>}
        <div className="flex flex-wrap gap-2">
          {ticket.reopenUntil && (reason === null
            ? <button key="ask" type="button" className={btn} onClick={() => setReason("")}>{t("ticket.reopen")}</button>
            : <button key="send" type="submit" className={btn} disabled={busy || reason.trim().length < 3}>{t("ticket.reopen")}</button>)}
          <Link href="/portal/new" className={ghostBtn}>{t("ticket.newTicket")}</Link>
        </div>
      </form>
    </section>
  );
}

export function PortalCatalog() {
  const t = useTranslations("portal");
  const router = useRouter();
  const [items, setItems] = useState<PortalItem[] | null>(null);
  const [processes, setProcesses] = useState<OpenProcess[]>([]);
  const [open, setOpen] = useState<PortalItem | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let a = true;
    // Processos antes dos serviços: a tela só aparece com os dois.
    Promise.all([api.get<OpenProcess[]>("portal/processes").catch(() => []), api.get<PortalItem[]>("portal/catalog").catch(() => [])]).then(([p, r]) => { if (a) { setProcesses(p); setItems(r); } });
    return () => { a = false; };
  }, []);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!open) return;
    const f = new FormData(e.currentTarget);
    setBusy(true); setError(null); setFieldErrors({});
    try {
      const r = await api.post<{ id: string }>(`portal/catalog/${open.id}/requests`, { answers: readAnswers(open.fields, f), details: String(f.get("details") || "") || undefined });
      router.push(`/portal/tickets/${r.id}`);
    } catch (err) {
      const body = err instanceof ApiError ? (err.body as { errors?: { key: string; code: string }[] }) : null;
      if (body?.errors) setFieldErrors(Object.fromEntries(body.errors.map((x) => [x.key, x.code])));
      setError(t("error")); setBusy(false);
    }
  }
  return (
    <>
      <Title>{t("catalog.title")}</Title>
      <p className="-mt-4 mb-6 text-sm text-ax-muted">{t("catalog.lead")}</p>
      {open && (
        <form onSubmit={submit} className={`${card} mb-6 grid gap-4 p-5 md:grid-cols-2`} aria-label={open.name}>
          <header className="md:col-span-2">
            <h2 className="text-lg font-semibold">{open.name}</h2>
            {open.requiresApproval && <p className="mt-1 text-xs text-ax-warning">{t("catalog.needsApproval")}</p>}
          </header>
          {open.fields.map((fd) => <FieldInput key={fd.key} field={fd} error={fieldErrors[fd.key]} />)}
          <label className="grid gap-1 text-sm md:col-span-2">{t("catalog.details")}<textarea className={`${input} min-h-20`} name="details" maxLength={10_000} /></label>
          {error && <p role="alert" className="text-sm text-ax-danger md:col-span-2">{error}</p>}
          <div className="flex gap-2 md:col-span-2">
            <button className={btn} type="submit" disabled={busy}>{t("catalog.send")}</button>
            <button className={ghostBtn} type="button" onClick={() => setOpen(null)}>{t("catalog.cancel")}</button>
          </div>
        </form>
      )}
      {!items ? <Empty>{t("loading")}</Empty> : items.length + processes.length === 0 ? (
        <div className={card}><EmptyState icon={LayoutGrid} title={t("catalog.empty")} body={t("catalog.emptyBody")} /></div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {processes.map((p) => (
            <div key={p.id} className={`${card} flex flex-col gap-3 p-5`}>
              <h2 className="font-semibold">{p.name}</h2>
              {p.description && <p className="text-sm text-ax-muted">{p.description}</p>}
              <div className="mt-auto"><Link className={`${btn} inline-block`} href={`/portal/requests/new/${p.id}`}>{t("catalog.request")}</Link></div>
            </div>
          ))}
          {items.map((it) => (
            <div key={it.id} className={`${card} flex flex-col gap-3 p-5`}>
              <h2 className="font-semibold">{it.name}</h2>
              {it.description && <p className="text-sm text-ax-muted">{it.description}</p>}
              <div className="mt-auto"><button className={btn} type="button" onClick={() => { setOpen(it); setFieldErrors({}); setError(null); scrollTo({ top: 0, behavior: "smooth" }); }}>{t("catalog.request")}</button></div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
