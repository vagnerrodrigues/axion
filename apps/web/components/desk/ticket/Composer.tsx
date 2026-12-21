"use client";

import {
  BadgeDollarSign, Bold, CalendarDays, Check, ChevronDown, ChevronUp, CircleSlash, Clock, Code, Globe, Italic, List, Lock, MessageSquarePlus,
  Paperclip, Send, Timer, X,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { forwardRef, useId, useImperativeHandle, useRef, useState, type FormEvent } from "react";
import { Card, PanelHeader, Tooltip } from "@/components/ui/primitives";
import { api, ApiError, type Attachment, type Status } from "@/lib/desk/api";
import { formatDuration, MAX_ENTRY_MINUTES, parseDuration } from "@/lib/desk/duration";
import { fieldCls, formatBytes, iconBtn, primaryBtn, Segmented, Spinner } from "./parts";

const MAX_FILES = 10;
const MAX_BYTES = 15 * 1024 * 1024;
const QUICK = [15, 30, 60, 120];
const STEP = 15;

type Mode = "public" | "internal" | "hours";
type Billing = "billable" | "nonBillable";
type Then = "keep" | "pending_customer" | "resolved";
interface Pending { key: string; name: string; size: number; state: "uploading" | "done" | "error"; att?: Attachment; error?: string }

export interface ComposerHandle { applyDraft: (text: string) => void }

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/**
 * Um só bloco para o que o consultor escreve: resposta ao cliente, nota interna ou só o registro do
 * trabalho, com as horas no mesmo envio. Com horas, o texto vira a descrição do apontamento
 * (time_entries do Business) e mensagem + apontamento são gravados juntos, numa transação.
 */
export const Composer = forwardRef<ComposerHandle, {
  ticketId: string; status: Status; readOnly?: boolean;
  onDone: (then: Then) => Promise<void>; notify: (tone: "success" | "error", text: string) => void;
}>(function Composer({ ticketId, status, readOnly, onDone, notify }, ref) {
  const t = useTranslations("desk.workspace.composer");
  const ids = { text: useId(), time: useId(), date: useId(), hint: useId() };
  const [mode, setMode] = useState<Mode>("public");
  const [body, setBody] = useState("");
  const [files, setFiles] = useState<Pending[]>([]);
  const [time, setTime] = useState("");
  const [billing, setBilling] = useState<Billing>("billable");
  const [date, setDate] = useState("");
  const [showDate, setShowDate] = useState(false);
  const [then, setThen] = useState<Then>("keep");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const timeRef = useRef<HTMLInputElement>(null);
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

  const hoursOnly = mode === "hours";
  const internal = mode === "internal";
  const minutes = parseDuration(time);
  const hasTime = time.trim() !== "";
  const textError = touched && !body.trim() ? t(hoursOnly ? "descRequired" : "textRequired") : null;
  const timeError = touched && ((hasTime && minutes === null) ? t("timeInvalid") : hoursOnly && !hasTime ? t("timeRequired") : null);

  function wrap(before: string, after = before, linePrefix = false) {
    const el = area.current;
    if (!el) return;
    const { selectionStart: s, selectionEnd: e } = el;
    const sel = body.slice(s, e);
    const text = linePrefix ? sel.split("\n").map((l) => `${before}${l}`).join("\n") || before : `${before}${sel}${after}`;
    setBody(body.slice(0, s) + text + body.slice(e));
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(s + before.length, s + text.length - (linePrefix ? 0 : after.length)); });
  }

  async function addFiles(list: FileList | null) {
    if (!list) return;
    const room = MAX_FILES - files.length;
    if (list.length > room) notify("error", t("tooMany", { n: MAX_FILES }));
    for (const f of [...list].slice(0, Math.max(0, room))) {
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

  const step = (dir: 1 | -1) => {
    const next = Math.min(MAX_ENTRY_MINUTES, Math.max(STEP, (Math.round((minutes ?? 0) / STEP) + dir) * STEP));
    setTime(formatDuration(next));
  };

  const uploading = files.some((f) => f.state === "uploading");
  async function submit(e?: FormEvent) {
    e?.preventDefault();
    setTouched(true);
    const text = body.trim();
    if (!text) { area.current?.focus(); return; }
    if ((hasTime && minutes === null) || (hoursOnly && !hasTime)) { timeRef.current?.focus(); return; }
    if (uploading) return;
    setBusy(true); setError(null);
    const entry = minutes !== null ? { minutes, billable: billing === "billable", workDate: date || undefined } : undefined;
    try {
      if (hoursOnly) {
        await api.post(`tickets/${ticketId}/time-entries`, { ...entry, description: text.slice(0, 2000) });
      } else {
        const attachmentIds = files.filter((f) => f.state === "done").map((f) => f.att!.id);
        await api.post(`tickets/${ticketId}/messages`, {
          body: text, visibility: mode, attachmentIds: attachmentIds.length ? attachmentIds : undefined, timeEntry: entry,
        });
      }
      const timeText = entry ? t("loggedSuffix", { time: formatDuration(entry.minutes), billing: t(billing) }) : "";
      notify("success", `${t(hoursOnly ? "doneHours" : internal ? "doneNote" : "doneReply")}${timeText}`);
      setBody(""); setFiles([]); setTime(""); setTouched(false); setDate(""); setShowDate(false);
      const next = then; setThen("keep");
      await onDone(next);
    } catch (err) {
      const code = (err as { code?: string }).code;
      setError(t(code === "period_closed" ? "periodClosed" : "error"));
    } finally {
      setBusy(false);
    }
  }

  const label = hoursOnly ? t("submitHours")
    : minutes !== null ? t(internal ? "submitNoteHours" : "submitReplyHours", { time: formatDuration(minutes) })
    : t(internal ? "submitNote" : "submitReply");
  const statusOptions: Then[] = ["keep", ...(["pending_customer", "resolved"] as const).filter((s) => s !== status)];
  const placeholder = t(hoursOnly ? "placeholderHours" : internal ? "placeholderNote" : "placeholderReply");

  return (
    <Card className="p-5" aria-label={t("title")}>
      <div ref={box} className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-[12rem] flex-1"><PanelHeader icon={MessageSquarePlus} accent title={t("title")} /></div>
        <Segmented<Mode> size="sm" label={t("mode")} value={mode} onChange={(m) => { setMode(m); setError(null); }}
          options={[
            { value: "public", label: t("modes.public"), icon: Globe },
            { value: "internal", label: t("modes.internal"), icon: Lock, tone: "warning" },
            { value: "hours", label: t("modes.hours"), icon: Timer, tone: "neutral" },
          ]} />
      </div>

      <form onSubmit={submit} noValidate className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(240px,280px)]"
        onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) submit(); }}>
        {/* Texto: resposta, nota ou descrição do trabalho */}
        <div className="flex min-w-0 flex-col">
          <div className={`flex flex-1 flex-col overflow-hidden rounded-ax-lg border bg-ax-bg transition-colors focus-within:ring-2 ${textError ? "border-ax-danger/60 focus-within:ring-ax-danger/20" : internal ? "border-ax-warning/45 focus-within:ring-ax-warning/20" : "border-ax-border focus-within:border-ax-accent/60 focus-within:ring-ax-accent/20"}`}>
            <div className="flex items-center gap-0.5 border-b border-ax-border px-2 py-1">
              {[
                { icon: Bold, label: t("bold"), run: () => wrap("**") },
                { icon: Italic, label: t("italic"), run: () => wrap("*") },
                { icon: List, label: t("list"), run: () => wrap("- ", "", true) },
                { icon: Code, label: t("code"), run: () => wrap("`") },
              ].map((b) => (
                <Tooltip key={b.label} content={b.label}>
                  <button type="button" className={iconBtn} aria-label={b.label} onClick={b.run} disabled={readOnly}><b.icon aria-hidden className="size-4" /></button>
                </Tooltip>
              ))}
              <span className={`ml-auto hidden items-center gap-1.5 pr-1 text-xs sm:inline-flex ${internal ? "text-ax-warning" : "text-ax-muted"}`}>
                {hoursOnly ? <Timer aria-hidden className="size-3.5" /> : internal ? <Lock aria-hidden className="size-3.5" /> : <Globe aria-hidden className="size-3.5" />}
                {t(hoursOnly ? "hintHours" : internal ? "hintNote" : "hintReply")}
              </span>
            </div>
            <textarea id={ids.text} ref={area} value={body} disabled={readOnly} aria-label={t("text")} aria-invalid={!!textError}
              onChange={(e) => { setBody(e.target.value); if (error) setError(null); }} placeholder={placeholder}
              className="block min-h-[148px] w-full flex-1 resize-y bg-transparent px-3.5 py-3 text-sm leading-relaxed placeholder:text-ax-subtle focus:outline-none" />
            {files.length > 0 && !hoursOnly && (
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
          {textError && <p className="mt-1 text-xs text-ax-danger">{textError}</p>}
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <input ref={picker} type="file" multiple hidden onChange={(e) => addFiles(e.target.files)} />
            {!hoursOnly && (
              <button type="button" onClick={() => picker.current?.click()} disabled={readOnly || files.length >= MAX_FILES}
                className="inline-flex items-center gap-2 rounded-ax-sm px-2 py-1.5 text-sm text-ax-muted transition-colors hover:bg-ax-surface-2 hover:text-ax-text disabled:opacity-50">
                <Paperclip aria-hidden className="size-4" />{t("attach")}
              </button>
            )}
            <span className="text-xs text-ax-subtle">{t(hoursOnly ? "footHours" : "footMessage")}</span>
          </div>
        </div>

        {/* Horas e envio */}
        <div className="flex flex-col gap-3.5">
          <div>
            <label htmlFor={ids.time} className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-ax-muted">
              <Clock aria-hidden className="size-3.5" />{t("time")}
              {!hoursOnly && <span className="font-normal text-ax-subtle">{t("optional")}</span>}
            </label>
            <div className={`flex items-center rounded-ax-sm border bg-ax-bg transition-colors focus-within:border-ax-accent/60 focus-within:ring-2 focus-within:ring-ax-accent/20 ${timeError ? "border-ax-danger/60" : "border-ax-border hover:border-ax-border-strong"}`}>
              <input id={ids.time} ref={timeRef} value={time} disabled={readOnly} autoComplete="off"
                onChange={(e) => setTime(e.target.value)} onBlur={() => minutes && setTime(formatDuration(minutes))}
                onKeyDown={(e) => { if (e.key === "ArrowUp") { e.preventDefault(); step(1); } if (e.key === "ArrowDown") { e.preventDefault(); step(-1); } }}
                placeholder={t("timePlaceholder")} aria-invalid={!!timeError} aria-describedby={ids.hint}
                className="min-w-0 flex-1 bg-transparent px-3 py-2 text-sm font-medium tabular-nums placeholder:font-normal placeholder:text-ax-subtle focus:outline-none focus-visible:outline-none" />
              {hasTime && (
                <button type="button" aria-label={t("clearTime")} onClick={() => setTime("")} className="px-1.5 text-ax-muted hover:text-ax-text"><X aria-hidden className="size-3.5" /></button>
              )}
              <div className="flex flex-col border-l border-ax-border">
                <button type="button" aria-label={t("more")} onClick={() => step(1)} disabled={readOnly} className="px-2 py-0.5 text-ax-muted hover:text-ax-text"><ChevronUp aria-hidden className="size-3.5" /></button>
                <button type="button" aria-label={t("less")} onClick={() => step(-1)} disabled={readOnly} className="px-2 py-0.5 text-ax-muted hover:text-ax-text"><ChevronDown aria-hidden className="size-3.5" /></button>
              </div>
            </div>
            <p id={ids.hint} className={`mt-1 text-xs ${timeError ? "text-ax-danger" : "text-ax-subtle"}`}>
              {timeError ?? (minutes && time.trim() !== formatDuration(minutes) ? t("parsed", { time: formatDuration(minutes) }) : t(hoursOnly ? "timeHint" : "timeHintOptional"))}
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {QUICK.map((q) => (
                <button key={q} type="button" disabled={readOnly} onClick={() => setTime(minutes === q ? "" : formatDuration(q))}
                  className={`rounded-full border px-2.5 py-0.5 text-xs tabular-nums transition-colors ${minutes === q ? "border-ax-accent/60 bg-ax-accent/10 text-ax-accent" : "border-ax-border text-ax-muted hover:border-ax-border-strong hover:text-ax-text"}`}>
                  {formatDuration(q)}
                </button>
              ))}
            </div>
          </div>

          <div className={minutes === null && !hoursOnly ? "opacity-50" : ""}>
            <p className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-ax-muted"><BadgeDollarSign aria-hidden className="size-3.5" />{t("billing")}</p>
            <Segmented<Billing> label={t("billing")} value={billing} onChange={setBilling}
              options={[{ value: "billable", label: t("billable"), icon: Check }, { value: "nonBillable", label: t("nonBillable"), icon: CircleSlash, tone: "neutral" }]} />
          </div>

          {showDate ? (
            <div>
              <label htmlFor={ids.date} className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-ax-muted"><CalendarDays aria-hidden className="size-3.5" />{t("date")}</label>
              <input id={ids.date} type="date" value={date || today()} max={today()} onChange={(e) => setDate(e.target.value)} className={`${fieldCls} [color-scheme:dark]`} />
            </div>
          ) : (
            <button type="button" onClick={() => setShowDate(true)} disabled={readOnly}
              className="inline-flex w-fit items-center gap-1.5 text-xs text-ax-muted hover:text-ax-text">
              <CalendarDays aria-hidden className="size-3.5" />{t("dateToday")}
            </button>
          )}

          <div className="mt-auto space-y-2">
            <label className="flex items-center justify-between gap-2 text-xs text-ax-muted">
              {t("then")}
              <select value={then} onChange={(e) => setThen(e.target.value as Then)} disabled={readOnly}
                className="rounded-ax-sm border border-ax-border bg-ax-bg px-2 py-1.5 text-xs text-ax-text focus:border-ax-accent/60 focus:outline-none">
                {statusOptions.map((s) => <option key={s} value={s}>{t(`thenOptions.${s}`)}</option>)}
              </select>
            </label>
            {error && <p role="alert" className="text-xs text-ax-danger">{error}</p>}
            <Tooltip content={t("shortcut")} className="w-full">
              <button type="submit" className={`${primaryBtn} w-full`} disabled={busy || uploading || readOnly}>
                {busy ? <Spinner /> : hoursOnly ? <Check aria-hidden className="size-4" /> : <Send aria-hidden className="size-4" />}{label}
              </button>
            </Tooltip>
          </div>
        </div>
      </form>
    </Card>
  );
});
