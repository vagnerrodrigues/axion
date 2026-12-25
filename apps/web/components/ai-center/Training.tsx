"use client";

import { Check, RotateCcw, Send, ThumbsDown, ThumbsUp, X } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { ProposalCard } from "@/components/assistant/ProposalCard";
import { btn, Empty, ghostBtn, input } from "@/components/desk/ui";
import { Spinner } from "@/components/desk/ticket/parts";
import { Card, Skeleton } from "@/components/ui/primitives";
import type { FeedbackList } from "@/lib/ai-center/api";
import { streamMessage, type AssistantMessage, type Proposal } from "@/lib/assistant/api";
import { api, ApiError } from "@/lib/desk/api";
import { Shell, useLoad } from "./common";
import { Teach } from "./Teach";

interface Requester { id: string; name: string; client: string; openTickets: number[] }
/** Mensagem na tela; `expected` = ferramenta que o exemplo deveria fazer a IA chamar. */
type Item = AssistantMessage & { question?: string; expected?: string };

/** Casos que já falharam uma vez: servem de prova de que continuam funcionando. */
const EXAMPLES = [
  { key: "close", tool: "propose_resolve" },
  { key: "note", tool: "propose_resolve" },
  { key: "sefaz", tool: "sefaz_status" },
] as const;

export function Training() {
  const t = useTranslations("aiCenter.training");
  const [mode, setMode] = useState<"teach" | "test">("teach");
  return (
    <Shell>
      <div role="tablist" aria-label={t("modes")} className="mb-4 flex w-fit gap-1 rounded-ax-sm border border-ax-border p-0.5 text-sm">
        {(["teach", "test"] as const).map((m) => (
          <button key={m} type="button" role="tab" aria-selected={mode === m} onClick={() => setMode(m)}
            className={`rounded-[6px] px-3 py-1.5 ${mode === m ? "bg-ax-surface-3 font-medium" : "text-ax-muted hover:text-ax-text"}`}>{t(`mode.${m}`)}</button>
        ))}
      </div>
      {mode === "teach" ? <Teach /> : <AsRequester />}
    </Shell>
  );
}

function AsRequester() {
  const t = useTranslations("aiCenter.training");
  const tools = useTranslations("assistant.tools");
  const locale = useLocale();
  const { data: people, failed } = useLoad<Requester[]>("ai/center/training/requesters");
  const { data: rated } = useLoad<FeedbackList>("ai/center/feedback?filter=all");
  const [contactId, setContactId] = useState<string | null>(null);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [live, setLive] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => { if (items.length || live !== null) end.current?.scrollIntoView({ block: "nearest" }); }, [items, live]);

  const person = people?.find((p) => p.id === contactId) ?? people?.[0];
  const toolName = (name: string) => (tools.has(name as "get_ticket") ? tools(name as "get_ticket") : name);
  const reset = () => { abort.current?.abort(); abort.current = null; setItems([]); setConversationId(null); setLive(null); setError(false); };

  async function send(text: string, { expected, fresh }: { expected?: string; fresh?: boolean } = {}) {
    const message = text.trim();
    if (!message || !person || (live !== null && !fresh)) return;
    if (fresh) reset();
    const ctl = new AbortController();
    abort.current = ctl;
    setError(false); setDraft(""); setLive("");
    setItems((list) => [...list, { id: `local-${list.length}`, role: "user", content: message, meta: {}, proposals: [] }]);
    let partial = "";
    try {
      await streamMessage("ai/center/training/messages", { message, contactId: person.id, conversationId: fresh ? undefined : conversationId ?? undefined, locale }, (e) => {
        if (ctl.signal.aborted) return;
        if (e.type === "start") setConversationId(e.conversationId);
        else if (e.type === "text") { partial += e.delta; setLive(partial); }
        else if (e.type === "done") setItems((list) => [...list, { ...e.message, question: message, expected }]);
        else if (e.type === "error") setError(true);
      }, ctl.signal);
    } catch {
      if (!ctl.signal.aborted) setError(true);
    }
    if (abort.current === ctl) { abort.current = null; setLive(null); }
  }

  const corrections = rated?.items.filter((f) => f.audience === "portal" && f.correction).slice(0, 8) ?? [];
  const ticket = person?.openTickets[0];

  return (
    <>
      <p className="mb-4 max-w-3xl text-sm text-ax-muted">{t("lead")}</p>
      {failed ? <Empty>{t("error")}</Empty> : !people ? <Skeleton className="h-64 w-full rounded-ax-xl" /> : !person ? <Empty>{t("nobody")}</Empty> : (
        <div className="grid items-start gap-4 lg:grid-cols-[300px_minmax(0,1fr)]">
          <Card className="space-y-4 p-4 text-sm">
            <label className="grid gap-1 text-xs text-ax-muted">{t("as")}
              <select className={`${input} text-ax-text`} value={person.id} onChange={(e) => { reset(); setContactId(e.target.value); }}>
                {people.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.client}</option>)}
              </select>
            </label>
            <div>
              <h2 className="mb-2 text-xs font-semibold">{t("examples")}</h2>
              <ul className="space-y-2">
                {EXAMPLES.filter((x) => x.key === "sefaz" || ticket).map((x) => {
                  const text = t(`example.${x.key}`, { n: String(x.key === "note" ? person.openTickets[1] ?? ticket : ticket ?? "") });
                  return (
                    <li key={x.key}>
                      <button type="button" disabled={live !== null} onClick={() => void send(text, { expected: x.tool, fresh: true })}
                        className="w-full rounded-ax border border-ax-border bg-ax-surface px-3 py-2 text-left hover:border-ax-border-strong hover:bg-ax-surface-2 disabled:opacity-50">
                        {text}<span className="mt-1 block text-[11px] text-ax-muted">{t("expected", { tool: toolName(x.tool) })}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              {!ticket && <p className="mt-2 text-xs text-ax-muted">{t("needsTicket")}</p>}
            </div>
            {corrections.length > 0 && (
              <div>
                <h2 className="mb-2 text-xs font-semibold">{t("mine")}</h2>
                <ul className="space-y-2">
                  {corrections.map((f) => (
                    <li key={f.id}>
                      <button type="button" disabled={live !== null} onClick={() => void send(f.question, { fresh: true })}
                        className="w-full rounded-ax border border-ax-border bg-ax-surface px-3 py-2 text-left hover:border-ax-border-strong hover:bg-ax-surface-2 disabled:opacity-50">
                        <span className="line-clamp-2">{f.question}</span><span className="mt-1 line-clamp-2 text-[11px] text-ax-muted">{f.correction}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </Card>

          <Card className="flex min-h-[420px] flex-col p-4">
            <ol className="flex-1 space-y-4">
              {items.map((m) => (
                <li key={m.id}>
                  {m.role === "user"
                    ? <p className="ml-auto w-fit max-w-[88%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md border border-ax-border-strong bg-ax-surface-3 px-3.5 py-2.5 text-sm">{m.content}</p>
                    : <Answer m={m} toolName={toolName} onAgain={() => void send(m.question!, { expected: m.expected, fresh: true })} />}
                </li>
              ))}
              {live !== null && (
                <li className="text-sm">
                  {live && <p className="mb-1 w-fit max-w-[88%] whitespace-pre-wrap rounded-2xl rounded-tl-md bg-ax-surface-2 px-3.5 py-2.5">{live}</p>}
                  <p className="flex items-center gap-2 text-ax-muted"><Spinner className="size-3.5" />{t("thinking")}</p>
                </li>
              )}
            </ol>
            <div ref={end} />
            {error && <p role="alert" className="mt-3 text-xs text-ax-danger">{t("error")}</p>}
            <form className="mt-4 flex gap-2" onSubmit={(e) => { e.preventDefault(); void send(draft); }}>
              <input className={`${input} min-w-0 flex-1`} value={draft} maxLength={4000} aria-label={t("placeholder")} placeholder={t("placeholder")} onChange={(e) => setDraft(e.target.value)} />
              <button type="submit" className={`${btn} inline-flex items-center gap-1.5`} disabled={!draft.trim() || live !== null}><Send aria-hidden className="size-4" />{t("send")}</button>
              {items.length > 0 && <button type="button" className={`${ghostBtn} inline-flex items-center gap-1.5`} onClick={reset}>{t("new")}</button>}
            </form>
          </Card>
        </div>
      )}
    </>
  );
}

/** Resposta da IA com o porquê e a correção. */
function Answer({ m, toolName, onAgain }: { m: Item; toolName: (n: string) => string; onAgain: () => void }) {
  const t = useTranslations("aiCenter.training");
  const trace = m.meta.trace;
  const [asking, setAsking] = useState(false);
  const [correction, setCorrection] = useState("");
  const [asGuidance, setAsGuidance] = useState(true);
  const [title, setTitle] = useState((m.question ?? "").slice(0, 120));
  const [state, setState] = useState<"helped" | "saved" | "savedGuidance" | "error" | "limit" | null>(null);
  const [busy, setBusy] = useState(false);
  const hit = m.expected && trace?.calls.some((c) => c.name === m.expected && c.ok);

  async function rate(helped: boolean) {
    setBusy(true); setState(null);
    try {
      const saved = await api.put<{ id: string }>(`ai/assistant/messages/${m.id}/feedback`, { helped, correction: helped ? undefined : correction.trim() });
      if (!helped && asGuidance)
        await api.post("ai/center/guidance", { title: title.trim(), content: correction.trim(), audience: "portal", feedbackId: saved.id });
      setState(helped ? "helped" : asGuidance ? "savedGuidance" : "saved");
      setAsking(false);
    } catch (e) {
      setState(e instanceof ApiError && e.code === "guidance_limit" ? "limit" : "error");
    }
    setBusy(false);
  }

  return (
    <div className="max-w-[92%] text-sm">
      <p className="w-fit whitespace-pre-wrap break-words rounded-2xl rounded-tl-md bg-ax-surface-2 px-3.5 py-2.5">{m.content.replaceAll("**", "") || t("error")}</p>
      {m.expected && (
        <p role="status" className={`mt-2 flex items-center gap-1.5 text-xs font-medium ${hit ? "text-ax-success" : "text-ax-danger"}`}>
          {hit ? <Check aria-hidden className="size-3.5" /> : <X aria-hidden className="size-3.5" />}{hit ? t("passed") : t("missed", { tool: toolName(m.expected) })}
        </p>
      )}
      {trace?.proposals.map((p, i) => <ProposalCard key={i} simulated audience="portal" proposal={{ ...p, id: `${m.id}-${i}`, status: "pending", result: null } as Proposal} />)}
      {trace && (
        <details open className="mt-2 rounded-ax border border-ax-border p-3 text-xs">
          <summary className="cursor-pointer font-semibold">{t("why")}</summary>
          {trace.calls.length === 0 ? <p className="mt-2 text-ax-warning">{t("noCalls")}</p> : (
            <ul className="mt-2 space-y-2">
              {trace.calls.map((c, i) => (
                <li key={i}>
                  <p className="font-medium">{toolName(c.name)}{!c.ok && <span className="text-ax-danger"> · {t("refused")}</span>}</p>
                  <p className="break-words text-ax-muted">{t("input")}: {JSON.stringify(c.input)}</p>
                  <details><summary className="cursor-pointer text-ax-muted">{t("output")}</summary><pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words">{c.output}</pre></details>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-ax-muted">{trace.guidance.length ? t("guidance", { list: trace.guidance.join(", ") }) : t("noGuidance")}</p>
          <p className="mt-1 text-ax-muted">{t("engine", { model: trace.model, seconds: Math.round(trace.latencyMs / 1000), tokens: trace.inputTokens + trace.outputTokens })}</p>
        </details>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className={`${ghostBtn} inline-flex items-center gap-1.5`} disabled={busy} onClick={() => void rate(true)}><ThumbsUp aria-hidden className="size-3.5" />{t("right")}</button>
        <button type="button" className={`${ghostBtn} inline-flex items-center gap-1.5`} aria-expanded={asking} onClick={() => setAsking((v) => !v)}><ThumbsDown aria-hidden className="size-3.5" />{t("wrong")}</button>
        <button type="button" className={`${ghostBtn} inline-flex items-center gap-1.5`} onClick={onAgain}><RotateCcw aria-hidden className="size-3.5" />{t("again")}</button>
      </div>
      {asking && (
        <form className="mt-2 grid gap-2" onSubmit={(e) => { e.preventDefault(); void rate(false); }}>
          <label className="grid gap-1 text-xs text-ax-muted">{t("correction")}
            <textarea className={`${input} min-h-24 text-sm text-ax-text`} required maxLength={2000} value={correction} onChange={(e) => setCorrection(e.target.value)} autoFocus />
          </label>
          <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={asGuidance} onChange={(e) => setAsGuidance(e.target.checked)} />{t("asGuidance")}</label>
          {asGuidance && (
            <label className="grid gap-1 text-xs text-ax-muted">{t("guidanceTitle")}
              <input className={`${input} text-ax-text`} required maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} />
            </label>
          )}
          <button type="submit" className={`${btn} justify-self-start`} disabled={busy || !correction.trim()}>{t("save")}</button>
        </form>
      )}
      {state && state !== "helped" && <p role="status" className={`mt-1 text-xs ${state === "error" || state === "limit" ? "text-ax-danger" : "text-ax-success"}`}>{t(state)}</p>}
      {state === "helped" && <p role="status" className="mt-1 text-xs text-ax-success">{t("saved")}</p>}
    </div>
  );
}
