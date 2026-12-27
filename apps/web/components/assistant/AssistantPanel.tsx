"use client";

import { ArrowUp, CircleAlert, FlaskConical, GraduationCap, History, Maximize2, Mic, MicOff, Settings, Paperclip, PhoneOff, PictureInPicture2, ScreenShare, Search, Sparkles, Square, SquarePen, Trash2, Volume2, VolumeX, X } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AssistantAvatar } from "@/components/avatar/AssistantAvatar";
import { AvatarMark } from "@/components/avatar/AvatarMark";
import { iconBtn, Spinner } from "@/components/desk/ticket/parts";
import { useMe } from "@/components/desk/AppShell";
import { Link, usePathname } from "@/i18n/navigation";
import { ROUTES, sendMessage, type AiStatus, type AssistantMessage, type Audience, type ConversationSummary, type Proposal } from "@/lib/assistant/api";
import { parseText, refHref, type Inline, type Ref } from "@/lib/assistant/text";
import { api, ApiError } from "@/lib/desk/api";
import type { GlobeState } from "@/lib/livia/state";
import { Feedback } from "./Feedback";
import { Mispronounced } from "./Mispronounced";
import { Attached, Bars, CallClock, useOnline, type QueuedFile } from "./call";
import { ProposalCard } from "./ProposalCard";
import { SENSITIVITIES, type Sensitivity } from "@/lib/assistant/vad";
import { useVoice } from "./useVoice";

const MAX_CHARS = 4000;
// controles maiores a partir daqui: o globo reserva mais espaço embaixo
const WIDE = "(min-width: 48rem) and (min-height: 40rem)";
const watchWide = (l: () => void) => { const q = matchMedia(WIDE); q.addEventListener("change", l); return () => q.removeEventListener("change", l); };
const ERRORS = ["ai_quota", "ai_person_quota", "ai_disabled", "ai_unavailable", "module_disabled", "network", "trial_expired"] as const;
type ErrorKey = (typeof ERRORS)[number] | "failed";
const errorKey = (code: string): ErrorKey => (ERRORS as readonly string[]).includes(code) ? (code as ErrorKey) : "failed";

/**
 * Conversa com a IA em formato de chamada: a assistente ocupa a tela e a conversa fica ao lado. Minimizada,
 * vira um painel junto de qualquer tela. Fica montada ao navegar, então a conversa acompanha a pessoa.
 * `inline` = a conversa é o conteúdo da tela (abertura de chamado no portal), com a saudação no lugar das sugestões.
 */
export function AssistantPanel({ open, onClose, audience = "staff", inline = false }: { open: boolean; onClose?: () => void; audience?: Audience; inline?: boolean }) {
  const t = useTranslations("assistant");
  const portal = audience === "portal";
  const routes = ROUTES[audience];
  const locale = useLocale();
  const me = useMe();
  const firstName = me.identity.name.trim().split(/\s+/)[0]!;
  const pathname = usePathname();
  const [compact, setCompact] = useState(false);
  const wideStage = useSyncExternalStore(watchWide, () => matchMedia(WIDE).matches, () => true);
  const [tab, setTab] = useState<"chat" | "notes" | "files">("chat");
  const [menu, setMenu] = useState(false);
  const [files, setFiles] = useState<QueuedFile[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  // Abrir um link da conversa leva para outra tela: a chamada encolhe para o painel e a pessoa vê a tela.
  const [seenPath, setSeenPath] = useState(pathname);
  if (seenPath !== pathname) { setSeenPath(pathname); if (open) setCompact(true); }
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
  // Sucesso e erro aparecem no avatar por um instante.
  const [flash, setFlash] = useState<"success" | "error" | null>(null);
  useEffect(() => {
    if (!flash) return;
    const id = setTimeout(() => setFlash(null), 2500);
    return () => clearTimeout(id);
  }, [flash]);
  const heard = useRef<(text: string) => void>(() => {});
  const voice = useVoice(audience, locale, open, live !== null, useCallback((text: string) => heard.current(text), []));
  const { quiet } = voice;
  // Só quem administra mexe no dicionário de pronúncia da organização.
  const canTeach = !portal && me.role === "admin";
  const canTrain = !portal && !inline && (me.role === "admin" || me.role === "manager");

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
    if (!message || (live && !spoken)) return;
    if (live) {
      // Falou por cima enquanto a resposta ainda chegava: ela para onde está e a nova pergunta segue.
      const running = abort.current;
      abort.current = null;
      running?.abort();
      if (live.text) setMessages((m) => [...m, { id: `partial-${m.length}`, role: "assistant", content: live.text, meta: { status: "failed", error: "aborted" }, proposals: [] }]);
    }
    voice.quiet();
    setFlash(null);
    const ctl = new AbortController();
    abort.current = ctl;
    setError(null); setDraft(""); setLive({ text: "", tool: null });
    setTab("chat"); setView("chat"); setMenu(false);
    setMessages((m) => [...m, { id: `local-${m.length}`, role: "user", content: message, meta: {}, proposals: [] }]);
    requestAnimationFrame(() => { if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight; });
    let partial = "", started = false;
    // Quem perguntou falando ouve a resposta, frase a frase, enquanto ela é escrita.
    let speech = null as ReturnType<typeof voice.startSpeech>;
    try {
      await sendMessage(audience, { message, conversationId: conversationId ?? undefined, locale, page: /^\/[\w\-/]*$/.test(pathname) ? pathname : undefined }, (e) => {
        if (ctl.signal.aborted) return;
        if (e.type === "start") { started = true; setConversationId(e.conversationId); }
        else if (e.type === "tool") setLive((l) => l && { ...l, tool: e.name });
        else if (e.type === "text") {
          partial += e.delta;
          setLive({ text: partial, tool: null });
          if (spoken) (speech ??= voice.startSpeech())?.push(partial);
        }
        else if (e.type === "done") {
          setMessages((m) => [...m, e.message]);
          if (spoken) (speech ??= voice.startSpeech())?.push(partial || e.message.content, true);
          // O cartão é alto e chega de uma vez: sem isto, os botões ficariam abaixo da dobra.
          if (e.message.proposals.length) requestAnimationFrame(() => { if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight; });
        }
        else { speech?.push(partial, true); setError(errorKey(e.code)); setFlash("error"); }
      }, ctl.signal);
    } catch (e) {
      if (abort.current !== ctl) return; // trocou de conversa: esta resposta não interessa mais
      speech?.push(partial, true);
      // Resposta interrompida continua visível, marcada como incompleta.
      if (partial || ctl.signal.aborted) setMessages((m) => [...m, { id: `partial-${m.length}`, role: "assistant", content: partial, meta: { status: "failed", error: "aborted" }, proposals: [] }]);
      if (!ctl.signal.aborted) { setError(errorKey(e instanceof ApiError ? e.code : "failed")); setFlash("error"); }
      if (!started && !ctl.signal.aborted) { setMessages((m) => m.slice(0, -1)); setDraft(message); }
    }
    if (abort.current === ctl) { abort.current = null; setLive(null); input.current?.focus(); }
  };

  useEffect(() => { heard.current = (text) => void send(text, true); });

  /** Larga a resposta em andamento (se houver) e troca o que está no painel. */
  const show = (id: string | null, list: AssistantMessage[]) => {
    const running = abort.current;
    abort.current = null;
    running?.abort();
    quiet();
    setLive(null); setError(null); setConversationId(id); setMessages(list); setView("chat"); setTab("chat"); setFiles([]); setMenu(false);
    requestAnimationFrame(() => { input.current?.focus(); if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight; });
  };

  /** Os arquivos juntados na conversa vão para o chamado assim que a pessoa confirma a ação. */
  const attach = async (ticketId: string) => {
    for (const f of files.filter((x) => x.state !== "sent")) {
      const set = (state: QueuedFile["state"]) => setFiles((list) => list.map((x) => (x.id === f.id ? { ...x, state } : x)));
      set("sending");
      try {
        await api.upload(`${portal ? "portal/tickets" : "tickets"}/${ticketId}/attachments?name=${encodeURIComponent(f.file.name)}`, f.file);
        set("sent");
      } catch { set("failed"); }
    }
  };
  const addFiles = (list: FileList | null) => {
    if (!list?.length) return;
    const added = Array.from(list, (file) => ({ id: crypto.randomUUID?.() ?? `${file.name}-${file.size}-${file.lastModified}-${Math.random()}`, file, state: "waiting" as const }));
    setFiles((f) => [...f, ...added]);
    setTab("files");
  };

  const decided = (messageId: string, p: Proposal) => {
    if (p.status === "approved") { setFlash("success"); if (p.result) void attach(p.result.ticketId); }
    setMessages((list) => list.map((m) => (m.id === messageId ? { ...m, proposals: m.proposals.map((x) => (x.id === p.id ? p : x)) } : m)));
    // O fechamento do cartão pode crescer além da tela.
    if (messages.at(-1)?.id === messageId) requestAnimationFrame(() => { if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight; });
  };

  const mock = status?.provider === "mock";
  const off = status && !status.enabled;
  const onTicket = /^\/tickets\/[\w-]+/.test(pathname);
  const suggestions = portal
    ? mock ? (["demoMine", "demoCreate"] as const)
      : pathname.startsWith("/portal/tickets/") ? (["portalSummary", "portalReply"] as const) : (["portalMine", "portalProblem"] as const)
    : mock ? (["demoOverview", "demoSearch", "demoCreate"] as const)
    : onTicket ? (["ticketSummary", "ticketReply", "ticketSimilar"] as const)
    : (["overview", "breached", "month", "create"] as const);

  const assistantName = status?.assistantName ?? me.tenant?.assistantName ?? null;
  const title = assistantName ? t("call.title", { name: assistantName }) : t("title");
  const call = inline || !compact;
  // O estado mostrado é o que está acontecendo de verdade: rede, microfone, resposta e voz.
  const online = useOnline();
  const presence = !online || error === "network" ? "lost" : off ? "offline"
    : voice.phase === "listening" ? "listening" : voice.phase === "speaking" ? "speaking"
    : voice.phase === "transcribing" || (live && (!live.text || live.tool)) ? "processing" : live ? "responding"
    : voice.micOpen ? "listening" : "micOff";
  // O avatar mostra o que está acontecendo de verdade; "executando" é consultar ou gravar algo no sistema.
  const globe: GlobeState = voice.phase === "listening" ? "listening" : live?.tool ? "executing"
    : voice.phase === "speaking" || live?.text ? "speaking" : live || voice.phase === "transcribing" ? "processing"
    : flash === "success" ? "executing" : flash === "error" ? "alert" : voice.micOpen ? "listening" : "idle";
  // resposta só escrita não reage ao microfone
  const globeAudio = globe === "speaking" && voice.phase !== "speaking" ? undefined : voice.audio;
  const tone = { listening: "text-ax-success", speaking: "text-[#38d6ff]", responding: "text-[#38d6ff]", processing: "text-ax-warning", micOff: "text-white/60", offline: "text-ax-danger", lost: "text-ax-danger" }[presence];
  const lively = presence === "listening" || presence === "speaking";
  const muteLabel = t(voice.muted ? "voice.unmute" : "voice.mute");
  const micLabel = voice.openMic ? t("voice.closeMic") : t(voice.phase === "listening" ? "voice.micStop" : "voice.mic");
  const micOff = !voice.openMic && (!!off || !!live || !!voice.micReason || voice.phase === "transcribing");
  const micTitle = voice.micReason ? t(`voice.${voice.micReason}`) : micLabel;
  // Com o microfone aberto, o botão fecha; fechado, grava uma frase.
  const onMic = voice.openMic ? () => voice.setOpenMic(false) : voice.toggleMic;
  const micActive = voice.openMic ? voice.micOpen : voice.phase === "listening";
  const sensitivity = voice.openMic && (
    <label className="flex items-center gap-1.5 rounded-full bg-black/50 py-1 pl-3 pr-1 text-xs text-white">
      <span className="text-white/70">{t("voice.sensitivity")}</span>
      <select value={voice.sensitivity} onChange={(e) => voice.setSensitivity(e.target.value as Sensitivity)} className="rounded-full bg-black/60 px-2 py-1">
        {SENSITIVITIES.map((v) => <option key={v} value={v}>{t(`voice.sensitivities.${v}`)}</option>)}
      </select>
    </label>
  );
  const modeSwitch = (
    <div role="radiogroup" aria-label={t("voice.mode")} className="flex gap-1 rounded-full bg-black/50 p-1 text-xs text-white">
      {([false, true] as const).map((v) => (
        <button key={String(v)} type="button" role="radio" aria-checked={voice.openMic === v} disabled={!!voice.micReason || !!off} onClick={() => voice.setOpenMic(v)}
          className={`whitespace-nowrap rounded-full px-3 py-1 disabled:opacity-40 ${voice.openMic === v ? "bg-[#087bff] font-medium" : "text-white/70 hover:text-white"}`}>
          {t(v ? "voice.modeOpen" : "voice.modeClosed")}
        </button>
      ))}
    </div>
  );
  const MuteIcon = voice.muted ? VolumeX : Volume2;
  const openHistory = () => { setView((v) => (v === "chat" ? "history" : "chat")); setTab("chat"); setMenu(false); };
  const end = () => { show(null, []); if (!inline) onClose?.(); };

  const demo = mock && (
    <p role="status" className="flex flex-none gap-2.5 border-b border-ax-warning/30 bg-ax-warning/10 px-5 py-2.5 text-xs leading-relaxed">
      <FlaskConical aria-hidden className="mt-0.5 size-4 flex-none text-ax-warning" />{t(portal ? "demoPortal" : "demo")}
    </p>
  );

  const conversation = (
    // `relative`: sem isto os textos `sr-only` (absolutos) escapam desta rolagem e esticam a página inteira.
    <div ref={scroller} className="relative min-h-0 flex-1 overflow-y-auto px-5 py-5">
            {inline && <div className="mb-5"><RichText text={assistantName ? t("call.greeting", { name: firstName, assistant: assistantName }) : t("greeting", { name: firstName })} /></div>}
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
                    <p className="ml-auto w-fit max-w-[88%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md border border-ax-border-strong bg-ax-surface-3 px-3.5 py-2.5 text-sm leading-relaxed"><span className="sr-only">{t("you")}: </span>{m.content}</p>
                  ) : (
                    <div className="flex items-start gap-2.5">
                      <Face />
                      <div className="min-w-0 flex-1">
                      <div className="rounded-2xl rounded-tl-md bg-ax-surface-2 px-3.5 py-2.5"><RichText text={m.content} refs={m.meta.refs} base={routes.base} /></div>
                      {m.meta.status && m.meta.status !== "ok" && (
                        <p className="mt-2 flex items-center gap-1.5 text-xs text-ax-warning"><CircleAlert aria-hidden className="size-3.5" />{t(m.meta.status === "refused" ? "refused" : m.meta.error === "aborted" ? "stopped" : "incomplete")}</p>
                      )}
                      {!!consulted(m).length && (
                        <p className="mt-2 flex items-start gap-1.5 text-xs text-ax-muted"><Search aria-hidden className="mt-0.5 size-3 flex-none" />{t("consulted", { list: [...new Set(consulted(m).map((n) => toolLabel(t, n)))].join(", ") })}</p>
                      )}
                      {m.proposals.map((p) => <ProposalCard key={p.id} audience={audience} proposal={p} onDecided={(x) => decided(m.id, x)} onNew={() => show(null, [])} />)}
                      {/* Resposta cortada no navegador não tem registro para avaliar. */}
                      {!/^(partial|local)-/.test(m.id) && <Feedback audience={audience} messageId={m.id} value={m.feedback ?? null} />}
                      {canTeach && !!m.content && <Mispronounced />}
                      </div>
                    </div>
                  )}
                </li>
              ))}
              {live && (
                <li className="flex items-start gap-2.5">
                  <Face />
                  <div className="min-w-0 flex-1">
                    {live.text && <div className="rounded-2xl rounded-tl-md bg-ax-surface-2 px-3.5 py-2.5"><RichText text={live.text} /></div>}
                    {(!live.text || live.tool) && <p className="mt-1 flex items-center gap-2 text-sm text-ax-muted"><Spinner className="size-3.5" />{live.tool ? t("consulting", { what: toolLabel(t, live.tool) }) : t("thinking")}</p>}
                  </div>
                </li>
              )}
            </ol>
            {/* Leitor de tela ouve a resposta pronta, não cada pedaço. */}
            <p className="sr-only" aria-live="polite">{live ? t("thinking") : messages.at(-1)?.role === "assistant" ? messages.at(-1)!.content : ""}</p>
    </div>
  );

  const composer = (
    <form className="flex-none border-t border-ax-border p-3" onSubmit={(e) => { e.preventDefault(); void send(draft); }}>
      {(error || off) && <p role="alert" className="mb-3 flex gap-2 text-xs text-ax-danger"><CircleAlert aria-hidden className="size-4 flex-none" />{t(`errors.${error ?? (status!.moduleEnabled ? "ai_disabled" : "module_disabled")}`)}</p>}
      {!call && <div className="mb-2 flex flex-wrap gap-2">{modeSwitch}{sensitivity}</div>}
      {voice.localVoice && !voice.muted && <p role="status" className="mb-2 text-xs text-ax-warning">{t("voice.localFallback")}</p>}
      {(voice.phase !== "off" || voice.problem) && (
        <p role="status" className={`mb-2 text-xs ${voice.problem ? "text-ax-warning" : "text-ax-muted"}`}>
          {voice.problem ? t(`voice.${voice.problem}`) : voice.phase === "listening" ? t("voice.listening") : voice.phase === "transcribing" ? t("voice.transcribing") : ""}
        </p>
      )}
      <div className="flex items-end gap-1.5 rounded-2xl border border-ax-border-strong bg-ax-bg p-2 transition-colors duration-150 focus-within:border-ax-accent/60">
        <button type="button" className={`${iconBtn} flex-none`} title={t("call.attach")} aria-label={t("call.attach")} disabled={!!off} onClick={() => picker.current?.click()}><Paperclip aria-hidden className="size-4" /></button>
        <textarea ref={input} value={draft} maxLength={MAX_CHARS} disabled={!!off} aria-label={t("placeholder")} placeholder={t("placeholder")}
          rows={Math.min(6, Math.max(1, draft.split("\n").length, Math.ceil(draft.length / 36)))} onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(draft); } }}
          style={{ outline: "none" }} // o foco aparece na moldura (focus-within)
          className="min-h-9 min-w-0 flex-1 resize-none bg-transparent px-1 py-1.5 text-sm leading-relaxed placeholder:text-ax-subtle disabled:opacity-50" />
        {!call && (
          <button type="button" aria-label={micLabel} aria-pressed={micActive} title={micTitle} disabled={micOff} onClick={onMic}
            className={`grid size-9 flex-none place-items-center rounded-ax disabled:opacity-40 ${micActive ? "bg-ax-danger text-white" : "bg-ax-surface-3 text-ax-text hover:brightness-125"}`}><Mic aria-hidden className="size-4" /></button>
        )}
        {live ? (
          <button type="button" aria-label={t("stop")} title={t("stop")} onClick={() => abort.current?.abort()} className="grid size-9 flex-none place-items-center rounded-ax bg-ax-surface-3 text-ax-text hover:brightness-125"><Square aria-hidden className="size-3.5 fill-current" /></button>
        ) : (
          <button type="submit" aria-label={t("send")} title={t("send")} disabled={!draft.trim() || !!off} className="grid size-9 flex-none place-items-center rounded-ax bg-ax-accent text-ax-accent-contrast transition-[filter] duration-150 hover:brightness-110 disabled:opacity-40"><ArrowUp aria-hidden className="size-4" strokeWidth={2.4} /></button>
        )}
      </div>
      <p className="mt-2 text-[11px] text-ax-muted">{t("footer")}</p>
    </form>
  );

  const fileInput = <input ref={picker} type="file" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />;
  const roundBtn = "grid size-12 flex-none place-items-center rounded-full bg-white/10 text-white transition-colors duration-150 hover:bg-white/20 disabled:opacity-40";
  const glass = "rounded-ax-lg border border-white/10 bg-[#081228]/80 text-white backdrop-blur";

  if (!call) return (
    <aside aria-label={title} hidden={!open} onKeyDown={(e) => { if (e.key === "Escape") onClose?.(); }}
      className={`${open ? "flex" : "hidden"} fixed inset-y-0 right-0 z-50 w-full flex-col overflow-hidden border-l border-ax-border bg-ax-sidebar shadow-ax-pop sm:w-[430px] min-[1400px]:sticky min-[1400px]:top-0 min-[1400px]:z-30 min-[1400px]:h-dvh min-[1400px]:shrink-0 min-[1400px]:shadow-none`}>
      {fileInput}
      <header className="flex h-16 flex-none items-center gap-1 border-b border-ax-border pl-5 pr-3">
        <Sparkles aria-hidden className="size-[18px] text-ax-accent" />
        <h2 className="ml-2 flex-1 truncate text-[15px] font-semibold tracking-tight">{title}</h2>
        {canTrain && <Link href="/ai/training" className={iconBtn} title={t("training")} aria-label={t("training")} onClick={onClose}><GraduationCap aria-hidden className="size-4" /></Link>}
        <button type="button" className={iconBtn} title={t("call.expand")} aria-label={t("call.expand")} onClick={() => setCompact(false)}><Maximize2 aria-hidden className="size-4" /></button>
        <button type="button" className={iconBtn} title={muteLabel} aria-label={muteLabel} aria-pressed={voice.muted} onClick={voice.toggleMute}><MuteIcon aria-hidden className="size-4" /></button>
        <button type="button" className={iconBtn} title={t("new")} aria-label={t("new")} onClick={() => show(null, [])}><SquarePen aria-hidden className="size-4" /></button>
        <button type="button" className={iconBtn} title={t("history")} aria-label={t("history")} aria-pressed={view === "history"} onClick={openHistory}><History aria-hidden className="size-4" /></button>
        {onClose && <button type="button" className={iconBtn} title={t("close")} aria-label={t("close")} onClick={onClose}><X aria-hidden className="size-4" /></button>}
      </header>
      {demo}
      {view === "history" ? <HistoryList audience={audience} current={conversationId} onOpen={show} /> : (
        <>
          {open && (
            <div className={`flex-none overflow-hidden bg-[#020817] transition-[height] duration-300 ${messages.length ? "h-36" : "h-60"}`}>
              <AssistantAvatar state={globe} audio={globeAudio} mouth={voice.mouth} label={title} />
            </div>
          )}
          {conversation}
          {files.length > 0 && <p className="flex-none px-5 pb-2 text-xs text-ax-muted">{t("call.filesCount", { n: files.length })}</p>}
          {composer}
        </>
      )}
    </aside>
  );

  const tabs = ["chat", "notes", "files"] as const;
  const corner = `${glass} grid size-10 place-items-center transition-colors duration-150 hover:bg-white/15`;
  const control = (label: string, button: React.ReactNode) => (
    <span className="flex flex-col items-center gap-1.5 px-1.5 @xl:w-24 @xl:px-0">{button}<span aria-hidden className="hidden whitespace-nowrap @xl:block text-center text-[10px] text-white/80 @3xl:text-[11px]">{label}</span></span>
  );
  const item = "flex w-full items-center gap-2 rounded-ax px-3 py-2 text-left hover:bg-white/10";
  return (
    <aside data-theme="dark" aria-label={title} hidden={!open} onKeyDown={(e) => { if (e.key === "Escape") { if (menu) setMenu(false); else onClose?.(); } }}
      className={`ax-call @container overflow-hidden ${inline ? "h-[calc(100dvh-16rem)] min-h-[560px] rounded-ax-xl border border-ax-border shadow-ax-card" : `fixed inset-0 z-50 ${open ? "" : "hidden"}`}`}>
      {fileInput}
      <div className="flex h-full flex-col @3xl:flex-row">
        <div className="relative h-[46%] flex-none bg-[#03070f] @3xl:h-auto @3xl:min-w-0 @3xl:flex-1">
          {open && <div className="absolute inset-0"><AssistantAvatar state={globe} audio={globeAudio} mouth={voice.mouth} label={title} top={wideStage ? 40 : 30} bottom={wideStage ? 150 : 92} /></div>}

          <div className="pointer-events-none absolute left-6 top-[38%] hidden border-l-2 border-[#087bff] pl-5 text-white @7xl:block">
            <p className="text-2xl font-semibold tracking-tight">{t("call.hello", { name: firstName })}</p>
            <p className="mt-1 text-sm text-white/60">{t("call.helloSub")}</p>
          </div>

          <div className="absolute left-3 top-3 flex flex-col items-start gap-3 @3xl:left-6 @3xl:top-5">
            <p className="flex items-center gap-4 text-white">
              <span className="text-base font-bold tracking-[0.3em]">AXION</span>
              <span className="hidden items-center gap-2 text-sm @xl:flex">
                <i className={`size-2.5 rounded-full bg-current ${tone}`} />{t(`call.presence.${presence}`)}
              </span>
            </p>
            <p className={`${glass} hidden items-center gap-5 px-4 py-2 text-xs @3xl:flex`}>
              <span><b className="block font-semibold">{t("title")}</b>{open && <CallClock />}</span>
              <Bars live={lively} className="text-[#087bff]" />
            </p>
          </div>

          <div className="absolute right-2 top-2 flex gap-2 text-white @3xl:right-4 @3xl:top-4">
            {canTrain && <Link href="/ai/training" className={`${glass} flex h-10 items-center gap-2 px-3 text-xs font-medium hover:bg-white/15`}><GraduationCap aria-hidden className="size-4" /><span className="hidden @xl:inline">{t("training")}</span><span className="sr-only @xl:hidden">{t("training")}</span></Link>}
            <button type="button" className={corner} title={muteLabel} aria-label={muteLabel} aria-pressed={voice.muted} onClick={voice.toggleMute}><MuteIcon aria-hidden className="size-4" /></button>
            {!inline && <button type="button" className={corner} title={t("call.minimize")} aria-label={t("call.minimize")} onClick={() => setCompact(true)}><PictureInPicture2 aria-hidden className="size-4" /></button>}
            {!inline && <button type="button" className={corner} title={t("close")} aria-label={t("close")} onClick={onClose}><X aria-hidden className="size-4" /></button>}
          </div>

          <div className="absolute bottom-1 left-1/2 flex -translate-x-1/2 flex-col items-center gap-1.5 @3xl:bottom-3">
            <p role="status" className={`${glass} flex items-center gap-3 whitespace-nowrap !rounded-full px-4 py-1.5 text-sm`}>
              <span className={`flex items-center gap-2 font-medium ${tone}`}><Bars live={lively} />{t(`call.presence.${presence}`)}</span>
              <span aria-hidden className="h-4 w-px bg-white/20" />
              <span className="max-w-48 truncate text-white/75">{assistantName ? title : t("title")}</span>
            </p>
            <div className="relative">
              {menu && (
                <div id="ax-call-settings" className={`${glass} absolute bottom-full left-1/2 z-10 mb-12 w-72 -translate-x-1/2 space-y-3 !bg-[#081228]/95 p-3 text-sm`}>
                  <p className="text-xs text-white/60">{t("voice.mode")}</p>
                  {modeSwitch}
                  {sensitivity}
                  <ul className="border-t border-white/10 pt-2">
                    <li><button type="button" className={item} onClick={() => show(null, [])}><SquarePen aria-hidden className="size-4" />{t("new")}</button></li>
                    <li><button type="button" className={item} onClick={openHistory}><History aria-hidden className="size-4" />{t("history")}</button></li>
                  </ul>
                </div>
              )}
              <div className={`${glass} flex items-start !rounded-[2rem] px-2 pb-2 pt-2.5 @3xl:px-3`}>
                {control(t("call.controls.mic"), (
                  <button type="button" className={`${roundBtn} ${micActive ? "!bg-[#087bff] shadow-[0_0_18px_#087bff99]" : ""}`} aria-label={micLabel} aria-pressed={micActive} title={micTitle} disabled={micOff} onClick={onMic}>
                    {micActive ? <Mic aria-hidden className="size-5" /> : <MicOff aria-hidden className="size-5" />}
                  </button>
                ))}
                {control(t("call.controls.screen"), <button type="button" className={roundBtn} aria-label={t("call.screenshot")} title={t("call.screenshot")} disabled={!!off} onClick={() => picker.current?.click()}><ScreenShare aria-hidden className="size-5" /></button>)}
                {control(t("call.controls.settings"), <button type="button" className={`${roundBtn} ${menu ? "!bg-white/25" : ""}`} aria-label={t("call.controls.settings")} title={t("call.controls.settings")} aria-expanded={menu} aria-controls="ax-call-settings" onClick={() => setMenu((v) => !v)}><Settings aria-hidden className="size-5" /></button>)}
                {control(t("call.controls.end"), <button type="button" className={`${roundBtn} !bg-[#e5121f] hover:brightness-110`} aria-label={t("call.end")} title={t("call.end")} onClick={end}><PhoneOff aria-hidden className="size-5" /></button>)}
              </div>
            </div>
          </div>
        </div>

        <div className="flex min-h-0 flex-1 flex-col border-ax-border bg-ax-surface @3xl:w-[26%] @3xl:min-w-[340px] @3xl:max-w-[560px] @3xl:flex-none @3xl:border-l">
          <div role="tablist" aria-label={title} className="flex flex-none border-b border-ax-border">
            {tabs.map((k) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => { setTab(k); setView("chat"); }}
                className={`-mb-px flex-1 border-b-2 px-2 py-3 text-sm ${tab === k ? "border-ax-accent font-medium text-ax-accent" : "border-transparent text-ax-muted hover:text-ax-text"}`}>
                {t(`call.tabs.${k}`)}{k === "files" && files.length > 0 ? ` (${files.length})` : ""}
              </button>
            ))}
          </div>
          {demo}
          {view === "history" ? <HistoryList audience={audience} current={conversationId} onOpen={show} />
            : tab === "chat" ? conversation
            : <Attached tab={tab} messages={messages} files={files} base={routes.base} toolLabel={(n) => toolLabel(t, n)} onRemove={(id) => setFiles((f) => f.filter((x) => x.id !== id))} />}
          {composer}
        </div>
      </div>
    </aside>
  );
}

/** A marca da assistente ao lado das respostas. */
const Face = () => <AvatarMark className="mt-1 size-8 flex-none rounded-full border border-[#2b8cff]/70" />;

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
    <div className="relative min-h-0 flex-1 overflow-y-auto p-3">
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
