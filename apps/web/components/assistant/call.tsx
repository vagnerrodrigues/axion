"use client";

import { FileText, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState, useSyncExternalStore } from "react";
import { iconBtn } from "@/components/desk/ticket/parts";
import { Link } from "@/i18n/navigation";
import type { AssistantMessage, Proposal } from "@/lib/assistant/api";
import { refHref } from "@/lib/assistant/text";

export interface QueuedFile { id: string; file: File; state: "waiting" | "sending" | "sent" | "failed" }

/** Barrinhas de áudio: paradas, ou se mexendo quando há voz. */
export function Bars({ live, className = "" }: { live?: boolean; className?: string }) {
  return (
    <span aria-hidden data-live={live || undefined} className={`ax-bars inline-flex h-4 items-center gap-[2px] ${className}`}>
      {[0.55, 1, 0.75, 0.45].map((h, i) => <i key={i} style={{ height: `${h * 100}%`, animationDelay: `${i * -0.23}s` }} />)}
    </span>
  );
}

/** Sem rede no aparelho. */
export function useOnline() {
  return useSyncExternalStore(
    (l) => { addEventListener("online", l); addEventListener("offline", l); return () => { removeEventListener("online", l); removeEventListener("offline", l); }; },
    () => navigator.onLine, () => true,
  );
}

/** Tempo da conversa na tela, contado desde que ela foi aberta. */
export function CallClock() {
  const [s, setS] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setS((v) => v + 1), 1000);
    return () => clearInterval(id);
  }, []);
  return <span className="tabular-nums">{new Date(s * 1000).toISOString().slice(11, 19)}</span>;
}

const subjectOf = (p: Proposal) => (p.action === "portal.reply" ? p.payload.subject : "ticket" in p.payload ? p.payload.ticket.subject : null);

/** Abas "Apontamentos" (o que foi preparado e consultado) e "Arquivos" (o que vai junto para o chamado). */
export function Attached({ tab, messages, files, base, toolLabel, onRemove }: {
  tab: "notes" | "files"; messages: AssistantMessage[]; files: QueuedFile[]; base: string;
  toolLabel: (name: string) => string; onRemove: (id: string) => void;
}) {
  const t = useTranslations("assistant.call");
  const box = "rounded-ax border border-ax-border bg-ax-surface-2 px-3 py-2.5";
  if (tab === "files") return (
    <div className="min-h-0 flex-1 overflow-y-auto p-4">
      <p className="mb-3 text-xs leading-relaxed text-ax-muted">{t("filesHint")}</p>
      {!files.length && <p className="py-6 text-center text-sm text-ax-muted">{t("noFiles")}</p>}
      <ul className="space-y-2">
        {files.map((f) => (
          <li key={f.id} className={`${box} flex items-center gap-2`}>
            <FileText aria-hidden className="size-4 flex-none text-ax-muted" />
            <span className="min-w-0 flex-1"><span className="block truncate text-sm">{f.file.name}</span>
              <span className={`text-xs ${f.state === "failed" ? "text-ax-danger" : "text-ax-muted"}`}>{t(`fileState.${f.state}`)}</span></span>
            {f.state !== "sent" && f.state !== "sending" && <button type="button" className={iconBtn} aria-label={t("removeFile", { name: f.file.name })} title={t("removeFile", { name: f.file.name })} onClick={() => onRemove(f.id)}><X aria-hidden className="size-4" /></button>}
          </li>
        ))}
      </ul>
    </div>
  );
  const proposals = messages.flatMap((m) => m.proposals);
  const refs = [...new Map(messages.flatMap((m) => m.meta.refs ?? []).map((r) => [r.key, r])).values()];
  const tools = [...new Set(messages.flatMap((m) => m.meta.tools ?? []).filter((n) => !n.startsWith("propose_")).map(toolLabel))];
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-4">
      {!proposals.length && !refs.length && !tools.length && <p className="py-6 text-center text-sm text-ax-muted">{t("noNotes")}</p>}
      {proposals.length > 0 && (
        <section className="mb-4">
          <h3 className="mb-2 text-xs text-ax-muted">{t("prepared")}</h3>
          <ul className="space-y-2">
            {proposals.map((p) => <li key={p.id} className={box}><span className="block text-sm">{subjectOf(p)}</span><span className="text-xs text-ax-muted">{t(`proposalState.${p.status}`)}{p.result ? ` · #${p.result.number}` : ""}</span></li>)}
          </ul>
        </section>
      )}
      {refs.length > 0 && (
        <section className="mb-4">
          <h3 className="mb-2 text-xs text-ax-muted">{t("cited")}</h3>
          <ul className="space-y-1">{refs.map((r) => <li key={r.key}><Link href={refHref(r, base)} className="text-sm text-ax-accent hover:underline">{r.key} {r.label}</Link></li>)}</ul>
        </section>
      )}
      {tools.length > 0 && <p className="text-xs leading-relaxed text-ax-muted">{t("consultedList", { list: tools.join(", ") })}</p>}
    </div>
  );
}
