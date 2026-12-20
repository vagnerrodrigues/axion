"use client";

import { Bold, Code, Globe, Italic, List, Lock, Paperclip, Reply, Send, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { forwardRef, useImperativeHandle, useRef, useState, type FormEvent } from "react";
import { Card, PanelHeader, Tooltip } from "@/components/ui/primitives";
import { api, ApiError, type Attachment, type Status } from "@/lib/desk/api";
import { formatBytes, iconBtn, primaryBtn, Segmented, Spinner } from "./parts";

const MAX_FILES = 10;
const MAX_BYTES = 15 * 1024 * 1024;

type Mode = "public" | "internal";
type Then = "keep" | "pending_customer" | "resolved";
interface Pending { key: string; name: string; size: number; state: "uploading" | "done" | "error"; att?: Attachment; error?: string }

export interface ReplyHandle { applyDraft: (text: string) => void }

/**
 * Resposta ao cliente (ou nota interna). Independente do apontamento de horas: enviar
 * não registra tempo. Pode já mudar o status do chamado no mesmo envio.
 */
export const ReplyComposer = forwardRef<ReplyHandle, {
  ticketId: string; status: Status; readOnly?: boolean;
  onSent: (then: Then) => Promise<void>; notify: (tone: "success" | "error", text: string) => void;
}>(function ReplyComposer({ ticketId, status, readOnly, onSent, notify }, ref) {
  const t = useTranslations("desk.workspace.reply");
  const [mode, setMode] = useState<Mode>("public");
  const [body, setBody] = useState("");
  const [files, setFiles] = useState<Pending[]>([]);
  const [then, setThen] = useState<Then>("keep");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);

  useImperativeHandle(ref, () => ({
    applyDraft(text) {
      setMode("public");
      setBody(text);
      box.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      setTimeout(() => area.current?.focus(), 250);
    },
  }), []);

  /** Envolve a seleção com marcação simples (o histórico mostra formatada). */
  function wrap(before: string, after = before, linePrefix = false) {
    const el = area.current;
    if (!el) return;
    const { selectionStart: s, selectionEnd: e } = el;
    const sel = body.slice(s, e);
    const text = linePrefix ? sel.split("\n").map((l) => `${before}${l}`).join("\n") || before : `${before}${sel}${after}`;
    const next = body.slice(0, s) + text + body.slice(e);
    setBody(next);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(s + before.length, s + text.length - (linePrefix ? 0 : after.length)); });
  }

  async function addFiles(list: FileList | null) {
    if (!list) return;
    const room = MAX_FILES - files.length;
    const picked = [...list].slice(0, Math.max(0, room));
    if (list.length > room) notify("error", t("tooMany", { n: MAX_FILES }));
    for (const f of picked) {
      const key = `${f.name}-${f.size}-${Math.random().toString(36).slice(2)}`;
      if (f.size > MAX_BYTES) { setFiles((x) => [...x, { key, name: f.name, size: f.size, state: "error", error: t("tooLarge") }]); continue; }
      setFiles((x) => [...x, { key, name: f.name, size: f.size, state: "uploading" }]);
      api.upload<Attachment>(`tickets/${ticketId}/attachments?name=${encodeURIComponent(f.name)}`, f).then(
        (att) => setFiles((x) => x.map((p) => p.key === key ? { ...p, state: "done", att } : p)),
        (e) => setFiles((x) => x.map((p) => p.key === key ? { ...p, state: "error", error: e instanceof ApiError && e.code === "file_too_large" ? t("tooLarge") : t("uploadError") } : p)),
      );
    }
    if (picker.current) picker.current.value = "";
  }

  const uploading = files.some((f) => f.state === "uploading");
  async function submit(e?: FormEvent) {
    e?.preventDefault();
    const text = body.trim();
    if (!text) { setError(t("required")); area.current?.focus(); return; }
    if (uploading) return;
    setBusy(true); setError(null);
    try {
      const attachmentIds = files.filter((f) => f.state === "done").map((f) => f.att!.id);
      await api.post(`tickets/${ticketId}/messages`, { body: text, visibility: mode, attachmentIds: attachmentIds.length ? attachmentIds : undefined });
      setBody(""); setFiles([]);
      notify("success", t(mode === "public" ? "sent" : "noted"));
      const next = then; setThen("keep");
      await onSent(next);
    } catch {
      setError(t("sendError"));
    } finally {
      setBusy(false);
    }
  }

  const internal = mode === "internal";
  const statusOptions: Then[] = ["keep", ...(["pending_customer", "resolved"] as const).filter((s) => s !== status)];
  return (
    <Card className="p-5" aria-label={t("title")}>
      <div ref={box} className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-[12rem] flex-1"><PanelHeader icon={Reply} title={t("title")} /></div>
        <Segmented<Mode> size="sm" label={t("visibility")} value={mode} onChange={setMode}
          options={[{ value: "public", label: t("public"), icon: Globe }, { value: "internal", label: t("internal"), icon: Lock, tone: "warning" }]} />
      </div>

      <form onSubmit={submit} className="mt-4">
        <div className={`overflow-hidden rounded-ax-lg border bg-ax-bg transition-colors focus-within:ring-2 ${internal ? "border-ax-warning/45 focus-within:ring-ax-warning/20" : "border-ax-border focus-within:border-ax-accent/60 focus-within:ring-ax-accent/20"}`}>
          <div className="flex items-center gap-0.5 border-b border-ax-border px-2 py-1">
            {[
              { icon: Bold, label: t("bold"), run: () => wrap("**") },
              { icon: Italic, label: t("italic"), run: () => wrap("*") },
              { icon: List, label: t("list"), run: () => wrap("- ", "", true) },
              { icon: Code, label: t("code"), run: () => wrap("`") },
            ].map((b) => (
              <Tooltip key={b.label} content={b.label} side="top">
                <button type="button" className={iconBtn} aria-label={b.label} onClick={b.run} disabled={readOnly}><b.icon aria-hidden className="size-4" /></button>
              </Tooltip>
            ))}
            <span className={`ml-auto inline-flex items-center gap-1.5 pr-1 text-xs ${internal ? "text-ax-warning" : "text-ax-muted"}`}>
              {internal ? <Lock aria-hidden className="size-3.5" /> : <Globe aria-hidden className="size-3.5" />}
              {t(internal ? "internalHint" : "publicHint")}
            </span>
          </div>
          <textarea ref={area} value={body} disabled={readOnly}
            onChange={(e) => { setBody(e.target.value); if (error) setError(null); }}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) submit(); }}
            placeholder={t(internal ? "notePlaceholder" : "placeholder")} aria-label={t("title")} aria-invalid={!!error}
            className="block min-h-28 w-full resize-y bg-transparent px-3.5 py-3 text-sm leading-relaxed placeholder:text-ax-subtle focus:outline-none" />
          {files.length > 0 && (
            <ul className="flex flex-wrap gap-2 px-3 pb-3">
              {files.map((f) => (
                <li key={f.key} className={`inline-flex max-w-72 items-center gap-2 rounded-ax-sm border px-2.5 py-1.5 text-xs ${f.state === "error" ? "border-ax-danger/50 text-ax-danger" : "border-ax-border bg-ax-surface-2"}`}>
                  {f.state === "uploading" ? <Spinner className="size-3.5" /> : <Paperclip aria-hidden className="size-3.5 flex-none" />}
                  <span className="truncate">{f.name}</span>
                  <span className="flex-none text-ax-subtle">{f.error ?? formatBytes(f.size)}</span>
                  <button type="button" aria-label={t("removeFile", { name: f.name })} onClick={() => setFiles((x) => x.filter((p) => p.key !== f.key))}
                    className="grid size-4 place-items-center rounded text-ax-muted hover:text-ax-text"><X aria-hidden className="size-3" /></button>
                </li>
              ))}
            </ul>
          )}
        </div>
        {error && <p role="alert" className="mt-2 text-xs text-ax-danger">{error}</p>}

        <div className="mt-3 flex flex-wrap items-center gap-3">
          <input ref={picker} type="file" multiple hidden onChange={(e) => addFiles(e.target.files)} />
          <button type="button" className="inline-flex items-center gap-2 rounded-ax-sm px-2 py-1.5 text-sm text-ax-muted transition-colors hover:bg-ax-surface-2 hover:text-ax-text disabled:opacity-50"
            onClick={() => picker.current?.click()} disabled={readOnly || files.length >= MAX_FILES}>
            <Paperclip aria-hidden className="size-4" />{t("attach")}
          </button>
          <span className="hidden text-xs text-ax-subtle sm:inline">{t("noHours")}</span>
          <div className="ml-auto flex items-center gap-2">
            <label className="flex items-center gap-2 text-xs text-ax-muted">
              <span className="hidden md:inline">{t("then")}</span>
              <select value={then} onChange={(e) => setThen(e.target.value as Then)} disabled={readOnly}
                className="rounded-ax-sm border border-ax-border bg-ax-bg px-2 py-1.5 text-xs text-ax-text focus:border-ax-accent/60 focus:outline-none">
                {statusOptions.map((s) => <option key={s} value={s}>{t(`thenOptions.${s}`)}</option>)}
              </select>
            </label>
            <Tooltip content={t("shortcut")}>
              <button type="submit" className={primaryBtn} disabled={busy || uploading || readOnly}>
                {busy ? <Spinner /> : <Send aria-hidden className="size-4" />}
                {t(internal ? "addNote" : "send")}
              </button>
            </Tooltip>
          </div>
        </div>
      </form>
    </Card>
  );
});
