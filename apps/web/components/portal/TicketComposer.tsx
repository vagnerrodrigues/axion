"use client";

import { ArrowDown, Paperclip, Send, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { formatBytes, iconBtn, Spinner } from "@/components/desk/ticket/parts";
import { MAX_FILES, useUploads } from "@/components/desk/ticket/useUploads";
import { btn, card } from "@/components/desk/ui";
import { api, ApiError } from "@/lib/desk/api";
import { pastedFiles } from "@/lib/desk/paste";

/** Caixa de mensagem do cliente, presa ao rodapé da tela. Aceita arquivo escolhido, solto ou colado (Ctrl+V). */
export function TicketComposer({ ticketId, resolved, onSent, latest }: {
  ticketId: string; resolved: boolean; onSent: () => Promise<void>;
  /** A pessoa subiu para reler: botão que volta à última mensagem (`unseen`: chegou outra enquanto isso). */
  latest: { unseen: boolean; jump: () => void } | null;
}) {
  const t = useTranslations("portal");
  const path = `portal/tickets/${ticketId}`;
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const up = useUploads(path, () => setError(t("ticket.tooMany", { n: MAX_FILES })));
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);

  // Começa baixa, para a conversa caber na tela, e cresce com o texto.
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, Math.round(window.innerHeight * 0.3))}px`;
  }, [draft]);

  // Abre com o cursor na caixa. No toque não: o teclado cobriria a conversa que a pessoa veio ler (a caixa já está à vista).
  useEffect(() => {
    if (!matchMedia("(hover: hover) and (pointer: fine)").matches || document.activeElement?.matches("input, textarea, select")) return;
    area.current?.focus({ preventScroll: true });
  }, []);

  const add = (files: File[]) => { if (files.length) { setError(null); up.add(files); } };
  const ready = !busy && !up.uploading && (!!draft.trim() || up.ids.length > 0);

  async function send(e?: FormEvent) {
    e?.preventDefault();
    if (!ready) return;
    setBusy(true); setError(null);
    try {
      await api.post(`${path}/messages`, { body: draft.trim(), attachmentIds: up.ids.length ? up.ids : undefined });
      setDraft(""); up.clearSent();
      if (up.failed) setError(t("ticket.failedKept"));
      await onSent();
    } catch (err) {
      setError(err instanceof ApiError && err.code === "ticket_closed" ? t("ticket.closed") : t("error"));
    } finally {
      setBusy(false);
      area.current?.focus();
    }
  }

  return (
    <div className="sticky bottom-0 z-20 -mx-1 mt-auto bg-gradient-to-t from-ax-bg from-85% to-transparent px-1 pb-4 pt-6">
      {latest && (
        <button type="button" onClick={latest.jump}
          className={`ax-enter absolute inset-x-0 -top-4 mx-auto inline-flex w-fit items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium shadow-ax-pop ${latest.unseen ? "border-ax-accent bg-ax-accent text-ax-accent-contrast" : "border-ax-border bg-ax-surface-2 text-ax-text hover:bg-ax-surface-3"}`}>
          <ArrowDown aria-hidden className="size-3.5" />{t(latest.unseen ? "ticket.newMessage" : "ticket.latest")}
        </button>
      )}
      <form onSubmit={send} aria-label={t("ticket.reply")} className={`${card} p-2 focus-within:border-ax-accent/60 ${dragging ? "border-ax-accent ring-2 ring-ax-accent/30" : ""}`}
        onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void send(); } }}
        onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDragging(true); } }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false); }}
        onDrop={(e) => { if (!e.dataTransfer.files.length) return; e.preventDefault(); setDragging(false); add([...e.dataTransfer.files]); }}>
        <textarea ref={area} rows={2} value={draft} maxLength={50_000} aria-label={t("ticket.reply")}
          onChange={(e) => setDraft(e.target.value)} placeholder={dragging ? t("ticket.dropHint") : t("ticket.replyPlaceholder")}
          onPaste={(e) => { const files = pastedFiles(e.clipboardData); if (files.length) { e.preventDefault(); add(files); } }}
          className="block min-h-[52px] w-full resize-none bg-transparent px-2 py-1.5 text-sm leading-relaxed placeholder:text-ax-subtle focus:outline-none focus-visible:outline-none!" />
        {up.files.length > 0 && (
          <ul className="flex max-h-32 flex-wrap gap-2 overflow-y-auto px-1 pb-2">
            {up.files.map((f) => (
              <li key={f.key} className={`inline-flex max-w-72 items-center gap-2 rounded-ax-sm border px-2 py-1 text-xs ${f.state === "error" ? "border-ax-danger/50 text-ax-danger" : "border-ax-border bg-ax-surface-2"}`}>
                {/* eslint-disable-next-line @next/next/no-img-element -- miniatura local, ainda no navegador */}
                {f.preview ? <img src={f.preview} alt="" className={`size-9 flex-none rounded object-cover ${f.state === "uploading" ? "opacity-50" : ""}`} /> : <Paperclip aria-hidden className="size-3.5 flex-none" />}
                <span className="truncate">{f.name}</span>
                {f.state === "uploading" ? <Spinner className="size-3.5 flex-none" /> : <span className="flex-none text-ax-subtle">{f.error ? t(`ticket.${f.error}`) : formatBytes(f.size)}</span>}
                <button type="button" aria-label={t("ticket.removeFile", { name: f.name })} onClick={() => up.remove(f.key)}
                  className="grid size-5 flex-none place-items-center rounded text-ax-muted hover:text-ax-text"><X aria-hidden className="size-3.5" /></button>
              </li>
            ))}
          </ul>
        )}
        {error && <p role="alert" className="px-2 pb-1.5 text-sm text-ax-danger">{error}</p>}
        <div className="flex items-center gap-2 border-t border-ax-border px-1 pt-2">
          <input ref={picker} type="file" multiple hidden onChange={(e) => { add([...(e.target.files ?? [])]); e.target.value = ""; }} />
          <button type="button" className={iconBtn} aria-label={t("ticket.attach")} title={t("ticket.attach")} disabled={up.full} onClick={() => picker.current?.click()}>
            <Paperclip aria-hidden className="size-4" />
          </button>
          <span className="min-w-0 flex-1 text-xs text-ax-subtle">
            {resolved ? t("ticket.reopenHint") : <span className="hidden sm:inline">{t("ticket.pasteHint")} · {t("ticket.shortcut")}</span>}
          </span>
          <button className={`${btn} inline-flex flex-none items-center gap-2`} type="submit" disabled={!ready}>
            {busy ? <Spinner /> : <Send aria-hidden className="size-4" />}{t("ticket.send")}
          </button>
        </div>
      </form>
    </div>
  );
}
