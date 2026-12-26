"use client";

import { Check, Send, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { btn, Empty, ghostBtn, input } from "@/components/desk/ui";
import { Spinner } from "@/components/desk/ticket/parts";
import { Card, Skeleton } from "@/components/ui/primitives";
import { Link } from "@/i18n/navigation";
import { api, ApiError } from "@/lib/desk/api";

const TARGETS = ["erp", "addons", "glossary", "about", "internal", "guidance"] as const;
interface Proposal { target: (typeof TARGETS)[number]; title: string; content: string }
interface Msg { id: string; role: "user" | "assistant"; content: string; proposal: Proposal | null; status: "pending" | "saved" | "discarded" | null }

/** Chat de ensino da organização: a IA diz o que entendeu e só guarda o que a pessoa aprovar. */
export function Teach() {
  const t = useTranslations("aiCenter.teach");
  const [items, setItems] = useState<Msg[] | null>(null);
  const [failed, setFailed] = useState(false);
  // Uma recomendação pode chegar aqui já com o assunto escrito; a pessoa revisa antes de enviar.
  const [draft, setDraft] = useState(useSearchParams().get("topic")?.slice(0, 2000) ?? "");
  const [sending, setSending] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const load = useCallback(() => api.get<Msg[]>("ai/center/training/teach").then(setItems, () => setFailed(true)), []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (items?.length || sending) end.current?.scrollIntoView({ block: "nearest" }); }, [items, sending]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    const message = draft.trim();
    if (!message || sending) return;
    setDraft(""); setSending(message); setError(false);
    try { await api.post("ai/center/training/teach", { message }); await load(); }
    catch { setError(true); setDraft(message); }
    setSending(null);
  }

  if (failed) return <Empty>{t("error")}</Empty>;
  if (!items) return <Skeleton className="h-64 w-full rounded-ax-xl" />;
  return (
    <Card className="flex max-w-3xl flex-col p-4">
      <p className="mb-3 text-sm text-ax-muted">{t("lead")} <Link href="/ai/context" className="font-medium text-ax-accent hover:underline">{t("seeContext")}</Link></p>
      <ol className="max-h-[60vh] min-h-56 flex-1 space-y-4 overflow-y-auto text-sm">
        {items.map((m) => (
          <li key={m.id}>
            <p className={`w-fit max-w-[88%] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2.5 ${m.role === "user" ? "ml-auto rounded-br-md border border-ax-border-strong bg-ax-surface-3" : "rounded-tl-md bg-ax-surface-2"}`}>{m.content}</p>
            {m.proposal && <Entry id={m.id} proposal={m.proposal} status={m.status} onDone={load} />}
          </li>
        ))}
        {sending && (
          <li className="space-y-2">
            <p className="ml-auto w-fit max-w-[88%] whitespace-pre-wrap rounded-2xl border border-ax-border-strong bg-ax-surface-3 px-3.5 py-2.5">{sending}</p>
            <p className="flex items-center gap-2 text-ax-muted"><Spinner className="size-3.5" />{t("thinking")}</p>
          </li>
        )}
        <div ref={end} />
      </ol>
      {error && <p role="alert" className="mt-3 text-xs text-ax-danger">{t("error")}</p>}
      <form className="mt-4 flex gap-2" onSubmit={send}>
        <textarea className={`${input} min-h-11 min-w-0 flex-1`} rows={2} value={draft} maxLength={2000} aria-label={t("placeholder")} placeholder={t("placeholder")}
          onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) void send(e); }} />
        <button type="submit" className={`${btn} inline-flex items-center gap-1.5`} disabled={!draft.trim() || !!sending}><Send aria-hidden className="size-4" />{t("send")}</button>
      </form>
    </Card>
  );
}

function Entry({ id, proposal, status, onDone }: { id: string; proposal: Proposal; status: Msg["status"]; onDone: () => Promise<unknown> }) {
  const t = useTranslations("aiCenter.teach");
  const [draft, setDraft] = useState(proposal);
  const [error, setError] = useState<"limit" | "error" | null>(null);
  const [busy, setBusy] = useState(false);

  async function decide(save: boolean) {
    setBusy(true); setError(null);
    try {
      await api.post(`ai/center/teach/${id}/${save ? "accept" : "discard"}`, save ? draft : {});
      await onDone();
    } catch (e) {
      setError(e instanceof ApiError && (e.code === "context_limit" || e.code === "guidance_limit") ? "limit" : "error");
    }
    setBusy(false);
  }

  if (status !== "pending")
    return <p className={`mt-2 text-xs ${status === "saved" ? "text-ax-success" : "text-ax-muted"}`}>{status === "saved" ? t("saved", { where: t(`targets.${proposal.target}`) }) : t("discarded")}</p>;
  return (
    <form className="mt-2 grid max-w-xl gap-2 rounded-ax-lg border border-dashed border-ax-accent/45 bg-ax-accent/[0.06] p-3.5" onSubmit={(e) => { e.preventDefault(); void decide(true); }}>
      <p className="font-semibold">{t("ask")}</p>
      <label className="grid gap-1 text-xs text-ax-muted">{t("where")}
        <select className={`${input} text-ax-text`} value={draft.target} onChange={(e) => setDraft({ ...draft, target: e.target.value as Proposal["target"] })}>
          {TARGETS.map((x) => <option key={x} value={x}>{t(`targets.${x}`)}</option>)}
        </select>
      </label>
      {draft.target === "guidance" && (
        <label className="grid gap-1 text-xs text-ax-muted">{t("title")}
          <input className={`${input} text-ax-text`} required maxLength={120} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
        </label>
      )}
      <label className="grid gap-1 text-xs text-ax-muted">{t("content")}
        <textarea className={`${input} min-h-20 text-sm text-ax-text`} required maxLength={2000} value={draft.content} onChange={(e) => setDraft({ ...draft, content: e.target.value })} />
      </label>
      <p className="text-xs text-ax-muted">{t(draft.target === "internal" ? "staffOnly" : "everyone")}</p>
      {error && <p role="alert" className="text-xs text-ax-danger">{t(error)}</p>}
      <div className="flex gap-2">
        <button type="submit" className={`${btn} inline-flex items-center gap-1.5`} disabled={busy}><Check aria-hidden className="size-4" />{t("save")}</button>
        <button type="button" className={`${ghostBtn} inline-flex items-center gap-1.5`} disabled={busy} onClick={() => void decide(false)}><X aria-hidden className="size-4" />{t("discard")}</button>
      </div>
    </form>
  );
}
