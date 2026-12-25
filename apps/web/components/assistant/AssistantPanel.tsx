"use client";

import { ArrowUp, CircleAlert, FlaskConical, History, Mic, Search, Sparkles, Square, SquarePen, Trash2, Volume2, VolumeX, X } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import { AxionAIAvatar, type AvatarState } from "@/components/ai-avatar/AxionAIAvatar";
import { iconBtn, Spinner } from "@/components/desk/ticket/parts";
import { useMe } from "@/components/desk/AppShell";
import { Link, usePathname } from "@/i18n/navigation";
import { ROUTES, sendMessage, type AiStatus, type AssistantMessage, type Audience, type ConversationSummary, type Proposal } from "@/lib/assistant/api";
import { parseText, refHref, type Inline, type Ref } from "@/lib/assistant/text";
import { api, ApiError } from "@/lib/desk/api";
import { Feedback } from "./Feedback";
import { ProposalCard } from "./ProposalCard";
import { useVoice } from "./useVoice";

const MAX_CHARS = 4000;
const ERRORS = ["ai_quota", "ai_person_quota", "ai_disabled", "ai_unavailable", "module_disabled", "network", "trial_expired"] as const;
type ErrorKey = (typeof ERRORS)[number] | "failed";
const errorKey = (code: string): ErrorKey => (ERRORS as readonly string[]).includes(code) ? (code as ErrorKey) : "failed";

/**
 * Conversa com a IA ao lado de qualquer tela. Em telas largas divide o espaço com o conteúdo; nas menores,
 * abre por cima. Fica montada ao navegar, então a conversa acompanha a pessoa de uma tela para outra.
 * `inline` = a conversa é o conteúdo da tela (abertura de chamado no portal), com a saudação no lugar das sugestões.
 */
export function AssistantPanel({ open, onClose, audience = "staff", inline = false }: { open: boolean; onClose?: () => void; audience?: Audience; inline?: boolean }) {
  const t = useTranslations("assistant");
  const portal = audience === "portal";
  const routes = ROUTES[audience];
  const locale = useLocale();
  const firstName = useMe().identity.name.trim().split(/\s+/)[0]!;
  const pathname = usePathname();
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [view, setView] = useState<"chat" | "history">("chat");
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<AssistantMessage[]>([]);
  const [live, setLive] = useState<{ text: string; tool: string | null } | null>(null);
  const [error, setError] = useState<ErrorKey | null>(null);
  const [draft, setDraft] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const abort = useRef<AbortController | null>(null);
  // Sucesso e erro aparecem no rosto por um instante.
  const [flash, setFlash] = useState<"success" | "error" | null>(null);
  useEffect(() => {
    if (!flash) return;
    const id = setTimeout(() => setFlash(null), 2500);
    return () => clearTimeout(id);
  }, [flash]);
  const heard = useRef<(text: string) => void>(() => {});
  const voice = useVoice(audience, locale, open, useCallback((text: string) => heard.current(text), []));
  const { quiet } = voice;

  useEffect(() => {
    if (!open) return;
    let alive = true;
    api.get<AiStatus>(routes.status).then((s) => alive && setStatus(s), () => {});
    input.current?.focus();
    return () => { alive = false; };
  }, [open, routes]);
  useEffect(() => () => abort.current?.abort(), []);

  // Acompanha o texto chegando, a não ser que a pessoa tenha rolado para cima.
  useEffect(() => {
    const el = scroller.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 160) el.scrollTop = el.scrollHeight;
  }, [live, messages]);

  const send = async (text: string, spoken = false) => {
    const message = text.trim();
    if (!message || live) return;
    voice.quiet();
    setFlash(null);
    const ctl = new AbortController();
    abort.current = ctl;
    setError(null); setDraft(""); setLive({ text: "", tool: null });
    setMessages((m) => [...m, { id: `local-${m.length}`, role: "user", content: message, meta: {}, proposals: [] }]);
    requestAnimationFrame(() => { if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight; });
    let partial = "", started = false;
    try {
      await sendMessage(audience, { message, conversationId: conversationId ?? undefined, locale, page: /^\/[\w\-/]*$/.test(pathname) ? pathname : undefined }, (e) => {
        if (ctl.signal.aborted) return;
        if (e.type === "start") { started = true; setConversationId(e.conversationId); }
        else if (e.type === "tool") setLive((l) => l && { ...l, tool: e.name });
        else if (e.type === "text") { partial += e.delta; setLive({ text: partial, tool: null }); }
        else if (e.type === "done") {
          setMessages((m) => [...m, e.message]);
          // Quem perguntou falando ouve a resposta.
          if (spoken) voice.say(e.message.content);
          // O cartão é alto e chega de uma vez: sem isto, os botões ficariam abaixo da dobra.
          if (e.message.proposals.length) requestAnimationFrame(() => { if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight; });
        }
        else { setError(errorKey(e.code)); setFlash("error"); }
      }, ctl.signal);
    } catch (e) {
      if (abort.current !== ctl) return; // trocou de conversa: esta resposta não interessa mais
      // Resposta interrompida continua visível, marcada como incompleta.
      if (partial || ctl.signal.aborted) setMessages((m) => [...m, { id: `partial-${m.length}`, role: "assistant", content: partial, meta: { status: "failed", error: "aborted" }, proposals: [] }]);
      if (!ctl.signal.aborted) { setError(errorKey(e instanceof ApiError ? e.code : "failed")); setFlash("error"); }
      if (!started && !ctl.signal.aborted) { setMessages((m) => m.slice(0, -1)); setDraft(message); }
    }
    if (abort.current === ctl) { abort.current = null; setLive(null); input.current?.focus(); }
  };

  useEffect(() => { heard.current = (text) => void send(text, true); });

  /** Larga a resposta em andamento (se houver) e troca o que está no painel. */
  const show = useCallback((id: string | null, list: AssistantMessage[]) => {
    const running = abort.current;
    abort.current = null;
    running?.abort();
    quiet();
    setLive(null); setError(null); setConversationId(id); setMessages(list); setView("chat");
    requestAnimationFrame(() => { input.current?.focus(); if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight; });
  }, [quiet]);

  const decided = (messageId: string, p: Proposal) => {
    if (p.status === "approved") setFlash("success");
    setMessages((list) => list.map((m) => (m.id === messageId ? { ...m, proposals: m.proposals.map((x) => (x.id === p.id ? p : x)) } : m)));
    // O fechamento do cartão pode crescer além da tela.
    if (messages.at(-1)?.id === messageId) requestAnimationFrame(() => { if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight; });
  };

  const mock = status?.provider === "mock";
  const face: AvatarState = voice.phase === "listening" ? "listening" : voice.phase === "speaking" || live?.text ? "responding"
    : live?.tool ? "processing" : live || voice.phase === "transcribing" ? "thinking" : flash ?? "idle";
  const off = status && !status.enabled;
  const onTicket = /^\/tickets\/[\w-]+/.test(pathname);
  const suggestions = portal
    ? mock ? (["demoMine", "demoCreate"] as const)
      : pathname.startsWith("/portal/tickets/") ? (["portalSummary", "portalReply"] as const) : (["portalMine", "portalProblem"] as const)
    : mock ? (["demoOverview", "demoSearch", "demoCreate"] as const)
    : onTicket ? (["ticketSummary", "ticketReply", "ticketSimilar"] as const)
    : (["overview", "breached", "month", "create"] as const);

  return (
    <aside aria-label={t("title")} hidden={!open} onKeyDown={(e) => { if (e.key === "Escape") onClose?.(); }}
      className={inline ? "flex h-[calc(100dvh-20rem)] sm:h-[calc(100dvh-15rem)] min-h-[560px] flex-col overflow-hidden rounded-ax-xl border border-ax-border bg-ax-surface shadow-ax-card" : `${open ? "flex" : "hidden"} fixed inset-y-0 right-0 z-50 w-full flex-col border-l border-ax-border bg-ax-sidebar shadow-ax-pop sm:w-[430px] min-[1400px]:sticky min-[1400px]:top-0 min-[1400px]:z-30 min-[1400px]:h-dvh min-[1400px]:shrink-0 min-[1400px]:shadow-none`}>
      <header className="flex h-16 flex-none items-center gap-1 border-b border-ax-border pl-5 pr-3">
        <Sparkles aria-hidden className="size-[18px] text-ax-accent" />
        <h2 className="ml-2 flex-1 truncate text-[15px] font-semibold tracking-tight">{t("title")}</h2>
        <button type="button" className={iconBtn} title={t(voice.muted ? "voice.unmute" : "voice.mute")} aria-label={t(voice.muted ? "voice.unmute" : "voice.mute")} aria-pressed={voice.muted} onClick={voice.toggleMute}>{voice.muted ? <VolumeX aria-hidden className="size-4" /> : <Volume2 aria-hidden className="size-4" />}</button>
        <button type="button" className={iconBtn} title={t("new")} aria-label={t("new")} onClick={() => show(null, [])}><SquarePen aria-hidden className="size-4" /></button>
        <button type="button" className={iconBtn} title={t("history")} aria-label={t("history")} aria-pressed={view === "history"} onClick={() => setView((v) => (v === "chat" ? "history" : "chat"))}><History aria-hidden className="size-4" /></button>
        {onClose && <button type="button" className={iconBtn} title={t("close")} aria-label={t("close")} onClick={onClose}><X aria-hidden className="size-4" /></button>}
      </header>

      {mock && (
        <p role="status" className="flex flex-none gap-2.5 border-b border-ax-warning/30 bg-ax-warning/10 px-5 py-2.5 text-xs leading-relaxed">
          <FlaskConical aria-hidden className="mt-0.5 size-4 flex-none text-ax-warning" />{t(portal ? "demoPortal" : "demo")}
        </p>
      )}

      {view === "history" ? <HistoryList audience={audience} current={conversationId} onOpen={show} /> : (
        <>
          {open && (
            <div className={`flex-none overflow-hidden bg-[#020817] transition-[height] duration-300 ${inline ? (messages.length ? "h-44" : "h-64") : messages.length ? "h-36" : "h-60"}`}>
              <AxionAIAvatar state={face} level={voice.level} label={t("voice.avatar")} />
            </div>
          )}
          <div ref={scroller} className="flex-1 overflow-y-auto px-5 py-5">
            {inline && <div className="mb-5"><RichText text={t("greeting", { name: firstName })} /></div>}
            {!inline && messages.length === 0 && !live && (
              <div className="flex min-h-full flex-col justify-end">
                <p className="text-lg font-semibold tracking-tight">{t(portal ? "emptyTitlePortal" : "emptyTitle")}</p>
                <p className="mt-1.5 text-sm leading-relaxed text-ax-muted">{t(portal ? "emptyBodyPortal" : "emptyBody")}</p>
                {!off && (
                  <ul className="mt-5 space-y-2">
                    {suggestions.map((k) => (
                      <li key={k}>
                        <button type="button" onClick={() => (k === "create" || k === "portalProblem" || k === "portalReply" ? (setDraft(t(`suggestions.${k}`)), input.current?.focus()) : void send(t(`suggestions.${k}`)))}
                          className="w-full rounded-ax border border-ax-border bg-ax-surface px-3.5 py-2.5 text-left text-sm transition-colors duration-150 hover:border-ax-border-strong hover:bg-ax-surface-2">{t(`suggestions.${k}`)}</button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            <ol className="space-y-5">
              {messages.map((m) => (
                <li key={m.id}>
                  {m.role === "user" ? (
                    <p className="ml-auto w-fit max-w-[88%] whitespace-pre-wrap break-words rounded-ax-lg bg-ax-surface-3 px-3.5 py-2.5 text-sm leading-relaxed"><span className="sr-only">{t("you")}: </span>{m.content}</p>
                  ) : (
                    <div>
                      <RichText text={m.content} refs={m.meta.refs} base={routes.base} />
                      {m.meta.status && m.meta.status !== "ok" && (
                        <p className="mt-2 flex items-center gap-1.5 text-xs text-ax-warning"><CircleAlert aria-hidden className="size-3.5" />{t(m.meta.status === "refused" ? "refused" : m.meta.error === "aborted" ? "stopped" : "incomplete")}</p>
                      )}
                      {!!consulted(m).length && (
                        <p className="mt-2 flex items-start gap-1.5 text-xs text-ax-muted"><Search aria-hidden className="mt-0.5 size-3 flex-none" />{t("consulted", { list: [...new Set(consulted(m).map((n) => toolLabel(t, n)))].join(", ") })}</p>
                      )}
                      {m.proposals.map((p) => <ProposalCard key={p.id} audience={audience} proposal={p} onDecided={(x) => decided(m.id, x)} onNew={() => show(null, [])} />)}
                      {/* Resposta cortada no navegador não tem registro para avaliar. */}
                      {!/^(partial|local)-/.test(m.id) && <Feedback audience={audience} messageId={m.id} value={m.feedback ?? null} />}
                    </div>
                  )}
                </li>
              ))}
              {live && (
                <li>
                  {live.text && <RichText text={live.text} />}
                  {(!live.text || live.tool) && <p className="mt-1 flex items-center gap-2 text-sm text-ax-muted"><Spinner className="size-3.5" />{live.tool ? t("consulting", { what: toolLabel(t, live.tool) }) : t("thinking")}</p>}
                </li>
              )}
            </ol>
            {/* Leitor de tela ouve a resposta pronta, não cada pedaço. */}
            <p className="sr-only" aria-live="polite">{live ? t("thinking") : messages.at(-1)?.role === "assistant" ? messages.at(-1)!.content : ""}</p>
          </div>

          <form className="flex-none border-t border-ax-border p-4" onSubmit={(e) => { e.preventDefault(); void send(draft); }}>
            {(error || off) && <p role="alert" className="mb-3 flex gap-2 text-xs text-ax-danger"><CircleAlert aria-hidden className="size-4 flex-none" />{t(`errors.${error ?? (status!.moduleEnabled ? "ai_disabled" : "module_disabled")}`)}</p>}
            {(voice.phase !== "off" || voice.problem) && (
              <p role="status" className={`mb-2 text-xs ${voice.problem ? "text-ax-warning" : "text-ax-muted"}`}>
                {voice.problem ? t(`voice.${voice.problem}`) : voice.phase === "listening" ? t("voice.listening") : voice.phase === "transcribing" ? t("voice.transcribing") : ""}
              </p>
            )}
            <div className="flex items-end gap-2 rounded-ax-lg border border-ax-border bg-ax-bg p-2 transition-colors duration-150 focus-within:border-ax-accent/60">
              <textarea ref={input} value={draft} maxLength={MAX_CHARS} disabled={!!off} aria-label={t("placeholder")} placeholder={t("placeholder")}
                rows={Math.min(6, Math.max(1, draft.split("\n").length, Math.ceil(draft.length / 44)))} onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(draft); } }}
                style={{ outline: "none" }} // o foco aparece na moldura (focus-within)
                className="min-h-9 flex-1 resize-none bg-transparent px-2 py-1.5 text-sm leading-relaxed placeholder:text-ax-subtle disabled:opacity-50" />
              <button type="button" aria-label={t(voice.phase === "listening" ? "voice.micStop" : "voice.mic")} aria-pressed={voice.phase === "listening"}
                title={voice.micReason ? t(`voice.${voice.micReason}`) : t(voice.phase === "listening" ? "voice.micStop" : "voice.mic")}
                disabled={!!off || !!live || !!voice.micReason || voice.phase === "transcribing"} onClick={voice.toggleMic}
                className={`grid size-9 flex-none place-items-center rounded-ax disabled:opacity-40 ${voice.phase === "listening" ? "bg-ax-danger text-white" : "bg-ax-surface-3 text-ax-text hover:brightness-125"}`}><Mic aria-hidden className="size-4" /></button>
              {live ? (
                <button type="button" aria-label={t("stop")} title={t("stop")} onClick={() => abort.current?.abort()} className="grid size-9 flex-none place-items-center rounded-ax bg-ax-surface-3 text-ax-text hover:brightness-125"><Square aria-hidden className="size-3.5 fill-current" /></button>
              ) : (
                <button type="submit" aria-label={t("send")} title={t("send")} disabled={!draft.trim() || !!off} className="grid size-9 flex-none place-items-center rounded-ax bg-ax-accent text-ax-accent-contrast transition-[filter] duration-150 hover:brightness-110 disabled:opacity-40"><ArrowUp aria-hidden className="size-4" strokeWidth={2.4} /></button>
              )}
            </div>
            <p className="mt-2 text-[11px] text-ax-muted">{t("footer")}</p>
          </form>
        </>
      )}
    </aside>
  );
}

/** Fontes da resposta; propor uma ação não é consultar. */
const consulted = (m: AssistantMessage) => (m.meta.tools ?? []).filter((n) => !n.startsWith("propose_"));

type T = ReturnType<typeof useTranslations<"assistant">>;
/** Ferramenta nova na API antes da tradução: mostra um nome genérico em vez de quebrar. */
const toolLabel = (t: T, name: string) => (t.has(`tools.${name as "get_ticket"}`) ? t(`tools.${name as "get_ticket"}`) : t("tools.other"));

function RichText({ text, refs, base }: { text: string; refs?: Ref[]; base?: string }) {
  const line = (parts: Inline[]) => parts.map((p, i) =>
    p.type === "ref" ? <Link key={i} href={refHref(p.ref, base)} title={p.ref.label} className="font-medium text-ax-accent underline-offset-2 hover:underline">{p.text}</Link>
      : p.type === "bold" ? <strong key={i} className="font-semibold">{p.text}</strong> : <span key={i}>{p.text}</span>);
  return (
    <div className="space-y-2.5 break-words text-sm leading-relaxed">
      {parseText(text, refs).map((b, i) =>
        b.type === "p" ? <p key={i}>{b.lines.map((l, n) => <span key={n}>{n > 0 && <br />}{line(l)}</span>)}</p>
          : b.type === "ul" ? <ul key={i} className="list-disc space-y-1 pl-5 marker:text-ax-subtle">{b.items.map((l, n) => <li key={n}>{line(l)}</li>)}</ul>
            : <ol key={i} className="list-decimal space-y-1 pl-5 marker:text-ax-muted">{b.items.map((l, n) => <li key={n}>{line(l)}</li>)}</ol>)}
    </div>
  );
}

function HistoryList({ audience, current, onOpen }: { audience: Audience; current: string | null; onOpen: (id: string | null, messages: AssistantMessage[]) => void }) {
  const t = useTranslations("assistant");
  const format = useFormatter();
  const path = `${ROUTES[audience].chat}/conversations`;
  const [rows, setRows] = useState<ConversationSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    api.get<ConversationSummary[]>(path).then((r) => alive && setRows(r), () => alive && setFailed(true));
    return () => { alive = false; };
  }, [path]);

  const open = (id: string) => api.get<{ messages: AssistantMessage[] }>(`${path}/${id}`).then((c) => onOpen(id, c.messages), () => setFailed(true));
  const remove = async (id: string) => {
    try {
      await api.del(`${path}/${id}`);
      setRows((r) => r?.filter((x) => x.id !== id) ?? null);
      if (id === current) onOpen(null, []);
    } catch { setFailed(true); }
  };

  return (
    <div className="flex-1 overflow-y-auto p-3">
      <p className="px-3 pb-3 pt-1 text-xs text-ax-muted">{t("private")}</p>
      {failed && <p role="alert" className="px-3 pb-3 text-xs text-ax-danger">{t("errors.failed")}</p>}
      {!rows && !failed && <p className="grid place-items-center py-10"><Spinner /></p>}
      {rows?.length === 0 && <p className="px-3 py-8 text-center text-sm text-ax-muted">{t("noHistory")}</p>}
      <ul className="space-y-0.5">
        {rows?.map((c) => (
          <li key={c.id} className={`group flex items-center rounded-ax pr-2 hover:bg-ax-surface-2 ${c.id === current ? "bg-ax-surface-2" : ""}`}>
            <button type="button" onClick={() => void open(c.id)} className="min-w-0 flex-1 px-3 py-2.5 text-left">
              <span className="block truncate text-sm">{c.title}</span>
              <span className="text-xs text-ax-muted">{format.dateTime(new Date(c.updatedAt), { dateStyle: "short", timeStyle: "short" })}</span>
            </button>
            <button type="button" className={iconBtn} title={t("delete")} aria-label={t("deleteNamed", { title: c.title })} onClick={() => void remove(c.id)}><Trash2 aria-hidden className="size-4" /></button>
          </li>
        ))}
      </ul>
    </div>
  );
}
