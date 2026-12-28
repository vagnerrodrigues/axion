"use client";

import {
  AtSign, Bold, CalendarDays, Check, ChevronDown, CircleSlash, Clock3, Code, Globe, Italic, Link2, Lock, Paperclip, Send, Smile, Timer, X,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { Tooltip } from "@/components/ui/primitives";
import { api, type Person, type Status } from "@/lib/desk/api";
import { formatDuration, parseDuration } from "@/lib/desk/duration";
import { mentionedNames, mentionQuery, suggest } from "@/lib/desk/mention";
import { pastedFiles } from "@/lib/desk/paste";
import { clock, formatBytes, iconBtn, Spinner, usePopover } from "./parts";
import { MAX_FILES, useUploads } from "./useUploads";

/** Opções rápidas do apontamento, em minutos. */
const PRESETS = [15, 30, 45, 60, 90, 120];
const EMOJIS = ["👍", "🙏", "✅", "👏", "🙂", "😉", "😊", "🚀", "🔧", "⚠️", "❗", "📎", "📌", "🕐", "💡", "🔍", "📄", "📊", "🎯", "🤝", "❌", "⏳", "🔒", "🙌"];

type Mode = "public" | "internal" | "hours";
type Then = "keep" | "pending_customer" | "resolved";

export interface ComposerHandle { applyDraft: (text: string) => void; focusNote: () => void }

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/**
 * Editor fixo no rodapé da conversa: resposta pública, nota interna ou só o registro de horas.
 * O apontamento fica no próprio editor; com horas, mensagem + apontamento são gravados numa só
 * transação (POST /messages com timeEntry) e o apontamento fica ligado à mensagem.
 */
export const Composer = forwardRef<ComposerHandle, {
  ticketId: string; status: Status; people: Person[]; meId: string; readOnly?: boolean;
  onDone: (then: Then) => Promise<void>; notify: (tone: "success" | "error", text: string) => void;
}>(function Composer({ ticketId, status, people, meId, readOnly, onDone, notify }, ref) {
  const t = useTranslations("desk.workspace.composer");
  const [chosen, setMode] = useState<Mode>("public");
  // Encerrado: a API recusa resposta ao cliente, então a caixa nem oferece.
  const locked = status === "resolved" || status === "closed" || status === "cancelled";
  const mode: Mode = locked && chosen === "public" ? "internal" : chosen;
  const [body, setBody] = useState("");
  const up = useUploads(`tickets/${ticketId}`, () => notify("error", t("tooMany", { n: MAX_FILES })));
  const { files, uploading } = up;
  const [time, setTime] = useState("");
  const [billable, setBillable] = useState(true);
  const [date, setDate] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const timeRef = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [cursor, setCursor] = useState(0);
  const [highlight, setHighlight] = useState(0);
  const [dismissed, setDismissed] = useState(-1);
  const [picked, setPicked] = useState<string[]>([]);
  const others = people.filter((p) => p.identityId !== meId);

  useImperativeHandle(ref, () => ({
    applyDraft(text) { setMode("public"); setBody(text); setTimeout(() => area.current?.focus(), 50); },
    focusNote() { setMode("internal"); setTimeout(() => area.current?.focus(), 50); },
  }), []);

  // Cresce com o texto até ~40% da altura da tela.
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, Math.round(window.innerHeight * 0.4))}px`;
  }, [body]);

  const hoursOnly = mode === "hours";
  const internal = mode === "internal";
  const minutes = parseDuration(time);
  const hasTime = time.trim() !== "";
  const textError = touched && !body.trim() ? t(hoursOnly ? "descRequired" : "textRequired") : null;
  const timeError = touched && hasTime && minutes === null ? t("timeInvalid") : touched && hoursOnly && !hasTime ? t("timeRequired") : null;

  const typing = hoursOnly || readOnly ? null : mentionQuery(body, cursor);
  const suggestions = typing && typing.start !== dismissed ? suggest(others, typing.query) : [];
  const active = Math.min(highlight, suggestions.length - 1);
  const willNotify = hoursOnly ? [] : mentionedNames(body, others);

  /** Troca o "@jo" digitado pelo nome completo. */
  function choose(p: Person) {
    if (!typing) return;
    const head = `${body.slice(0, typing.start)}@${p.name} `;
    setBody(head + body.slice(cursor));
    setPicked((ids) => [...ids, p.identityId]);
    setCursor(head.length);
    requestAnimationFrame(() => { area.current?.focus(); area.current?.setSelectionRange(head.length, head.length); });
  }

  function insert(text: string, select?: [number, number]) {
    const el = area.current;
    const s = el?.selectionStart ?? body.length, e = el?.selectionEnd ?? body.length;
    setBody(body.slice(0, s) + text + body.slice(e));
    requestAnimationFrame(() => {
      el?.focus();
      if (select) el?.setSelectionRange(s + select[0], s + select[1]);
      else el?.setSelectionRange(s + text.length, s + text.length);
    });
  }
  function wrap(before: string, after = before, fallback = "") {
    const el = area.current;
    const s = el?.selectionStart ?? body.length, e = el?.selectionEnd ?? body.length;
    const sel = body.slice(s, e) || fallback;
    insert(`${before}${sel}${after}`, [before.length, before.length + sel.length]);
  }

  function addFiles(list: FileList | File[] | null) {
    if (!list?.length || hoursOnly) return;
    up.add([...list]);
    if (picker.current) picker.current.value = "";
  }

  async function submit(then: Then = "keep", e?: FormEvent) {
    e?.preventDefault();
    setTouched(true);
    const text = body.trim();
    if (!text) { area.current?.focus(); return; }
    if ((hasTime && minutes === null) || (hoursOnly && !hasTime)) { timeRef.current?.focus(); return; }
    if (uploading || busy) return;
    setBusy(true); setError(null);
    const entry = minutes !== null ? { minutes, billable, workDate: date || undefined } : undefined;
    try {
      let mentioned: { names: string[]; email: boolean } | undefined;
      if (hoursOnly) {
        await api.post(`tickets/${ticketId}/time-entries`, { ...entry, description: text.slice(0, 2000) });
      } else {
        ({ mentioned } = await api.post<{ mentioned?: { names: string[]; email: boolean } }>(`tickets/${ticketId}/messages`, {
          body: text, visibility: mode, attachmentIds: up.ids.length ? up.ids : undefined, timeEntry: entry,
          mentionIds: picked.length ? [...new Set(picked)].slice(0, 20) : undefined,
        }));
      }
      const timeText = entry ? t("loggedSuffix", { time: formatDuration(entry.minutes), billing: t(billable ? "billable" : "nonBillable") }) : "";
      notify("success", `${t(hoursOnly ? "doneHours" : internal ? "doneNote" : "doneReply")}${timeText}${mentioned?.names.length ? t(mentioned.email ? "mentioned" : "mentionedNoEmail", { names: mentioned.names.join(", ") }) : ""}`);
      setBody(""); setPicked([]); up.clear(); setTime(""); setTouched(false); setDate(""); setBillable(true);
      await onDone(then);
    } catch (err) {
      const code = (err as { code?: string }).code;
      setError(t(code === "period_closed" ? "periodClosed" : code === "ticket_closed" ? "ticketClosed" : "error"));
    } finally {
      setBusy(false);
      requestAnimationFrame(() => area.current?.focus());
    }
  }

  const placeholder = t(hoursOnly ? "placeholderHours" : internal ? "placeholderNote" : "placeholderReply");
  const thenOptions = (["pending_customer", "resolved"] as const).filter((s) => s !== status && !locked);
  const ring = textError ? "border-ax-danger/60 focus-within:ring-ax-danger/20"
    : internal ? "border-ax-warning/50 focus-within:ring-ax-warning/20"
    : "border-ax-border focus-within:border-ax-accent/60 focus-within:ring-ax-accent/20";

  return (
    <form aria-label={t("title")} noValidate onSubmit={(e) => submit("keep", e)}
      onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void submit(); } }}
      onDragOver={(e) => { if (!hoursOnly && e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDragging(true); } }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => { e.preventDefault(); setDragging(false); void addFiles(e.dataTransfer.files); }}
      className="flex-none border-t border-ax-border bg-ax-surface/95 px-3 pb-3 pt-2.5 backdrop-blur sm:px-5 xl:px-8">
      <div className="mx-auto max-w-[1100px]">
        {locked && <p role="status" className="mb-2 flex items-center gap-2 text-xs text-ax-muted"><Lock aria-hidden className="size-3.5 flex-none" />{t("closedPublic")}</p>}
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div role="radiogroup" aria-label={t("mode")} className="inline-flex max-w-full overflow-x-auto rounded-ax border border-ax-border bg-ax-bg p-0.5 [scrollbar-width:none]">
            {([
              { v: "public", icon: Globe, on: "bg-ax-accent text-ax-accent-contrast" },
              { v: "internal", icon: Lock, on: "bg-ax-warning/15 text-ax-warning ring-1 ring-inset ring-ax-warning/40" },
              { v: "hours", icon: Timer, on: "bg-ax-surface-3 text-ax-text ring-1 ring-inset ring-ax-border-strong" },
            ] as const).map((o) => (
              <button key={o.v} type="button" role="radio" aria-checked={mode === o.v} disabled={locked && o.v === "public"} onClick={() => { setMode(o.v); setError(null); }}
                className={`inline-flex flex-none items-center gap-1.5 whitespace-nowrap rounded-[7px] px-2.5 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${mode === o.v ? o.on : "text-ax-muted hover:text-ax-text"}`}>
                <o.icon aria-hidden className="size-3.5" />{t(`modes.${o.v}`)}
              </button>
            ))}
          </div>
          <span className={`hidden items-center gap-1.5 text-xs md:inline-flex ${internal ? "text-ax-warning" : "text-ax-subtle"}`}>
            {internal ? <Lock aria-hidden className="size-3.5" /> : hoursOnly ? <Timer aria-hidden className="size-3.5" /> : <Globe aria-hidden className="size-3.5" />}
            {t(hoursOnly ? "hintHours" : internal ? "hintNote" : "hintReply")} · {t("shortcut")}
          </span>
        </div>

        <div className={`relative rounded-ax-lg border bg-ax-bg transition-colors focus-within:ring-2 ${ring} ${dragging ? "border-ax-accent ring-2 ring-ax-accent/30" : ""}`}>
          <textarea ref={area} value={body} disabled={readOnly} rows={2} aria-label={t("text")} aria-invalid={!!textError}
            onChange={(e) => { setBody(e.target.value); setCursor(e.target.selectionStart); setHighlight(0); if (error) setError(null); }} placeholder={placeholder}
            onSelect={(e) => setCursor(e.currentTarget.selectionStart)}
            aria-controls={suggestions.length ? "composer-mentions" : undefined}
            aria-activedescendant={suggestions.length ? `composer-mention-${active}` : undefined}
            onKeyDown={(e) => {
              if (!suggestions.length || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return;
              if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setHighlight((active + (e.key === "ArrowDown" ? 1 : suggestions.length - 1)) % suggestions.length); }
              else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); choose(suggestions[active]!); }
              else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setDismissed(typing!.start); }
            }}
            onPaste={(e) => { const pasted = hoursOnly ? [] : pastedFiles(e.clipboardData); if (pasted.length) { e.preventDefault(); addFiles(pasted); } }}
            className="block max-h-[40vh] min-h-[52px] w-full resize-none bg-transparent px-3.5 pb-1 pt-3 text-sm leading-relaxed placeholder:text-ax-subtle focus:outline-none" />
          {suggestions.length > 0 && (
            <ul id="composer-mentions" role="listbox" aria-label={t("mention")}
              className="ax-enter absolute bottom-full left-2 z-30 mb-2 w-64 rounded-ax-lg border border-ax-border bg-ax-surface p-1.5 shadow-ax-pop">
              {suggestions.map((p, i) => (
                <li key={p.identityId} id={`composer-mention-${i}`} role="option" aria-selected={i === active}>
                  {/* mousedown: escolher sem tirar o cursor da caixa. */}
                  <button type="button" tabIndex={-1} onMouseDown={(e) => { e.preventDefault(); choose(p); }} onMouseEnter={() => setHighlight(i)}
                    className={`flex w-full items-center gap-2 rounded-ax-sm px-2.5 py-1.5 text-left text-sm ${i === active ? "bg-ax-surface-2" : ""}`}>
                    <AtSign aria-hidden className="size-3.5 flex-none text-ax-muted" /><span className="truncate">{p.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {willNotify.length > 0 && (
            <p role="status" className="flex items-center gap-1.5 px-3.5 pb-1.5 text-xs text-ax-muted">
              <AtSign aria-hidden className="size-3.5 flex-none text-ax-accent" />{t("willNotify", { names: willNotify.join(", ") })}
            </p>
          )}
          {files.length > 0 && !hoursOnly && (
            <ul className="flex flex-wrap gap-2 px-3 pb-2">
              {files.map((f) => (
                <li key={f.key} className={`inline-flex max-w-72 items-center gap-2 rounded-ax-sm border px-2.5 py-1.5 text-xs ${f.state === "error" ? "border-ax-danger/50 text-ax-danger" : "border-ax-border bg-ax-surface-2"}`}>
                  {f.state === "uploading" ? <Spinner className="size-3.5" /> : <Paperclip aria-hidden className="size-3.5 flex-none" />}
                  <span className="truncate">{f.name}</span>
                  <span className="flex-none text-ax-subtle">{f.error ? t(f.error === "tooLarge" ? "tooLarge" : "uploadError") : formatBytes(f.size)}</span>
                  <button type="button" aria-label={t("removeFile", { name: f.name })} onClick={() => up.remove(f.key)}
                    className="grid size-4 place-items-center rounded text-ax-muted hover:text-ax-text"><X aria-hidden className="size-3" /></button>
                </li>
              ))}
            </ul>
          )}

          <div className="flex flex-wrap items-center gap-x-1 gap-y-2 border-t border-ax-border px-2 py-1.5">
            <input ref={picker} type="file" multiple hidden onChange={(e) => addFiles(e.target.files)} />
            <Tool label={t("attach")} icon={Paperclip} disabled={readOnly || hoursOnly || up.full} onClick={() => picker.current?.click()} />
            <EmojiButton disabled={readOnly} onPick={(e) => insert(e)} />
            <MentionButton disabled={readOnly || hoursOnly} people={others} onPick={(p) => { setPicked((ids) => [...ids, p.identityId]); insert(`@${p.name} `); }} />
            <span className="mx-1 hidden h-5 w-px bg-ax-border sm:block" aria-hidden />
            <Tool label={t("bold")} icon={Bold} disabled={readOnly} onClick={() => wrap("**", "**", t("boldSample"))} />
            <Tool label={t("italic")} icon={Italic} disabled={readOnly} onClick={() => wrap("*", "*", t("italicSample"))} />
            <Tool label={t("link")} icon={Link2} disabled={readOnly} onClick={() => wrap("", "", "https://")} />
            <Tool label={t("code")} icon={Code} disabled={readOnly} onClick={() => wrap("`", "`", "code")} />

            <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
              <TimePicker value={time} onChange={setTime} minutes={minutes} invalid={!!timeError} required={hoursOnly} inputRef={timeRef}
                date={date} onDate={setDate} disabled={readOnly} />
              <button type="button" role="switch" aria-checked={billable} disabled={readOnly} onClick={() => setBillable((b) => !b)}
                title={t("billingHint")}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-xs font-medium transition-colors ${minutes === null && !hoursOnly ? "opacity-55" : ""} ${billable ? "border-ax-success/40 bg-ax-success/10 text-ax-success" : "border-ax-border bg-ax-surface-2 text-ax-muted"}`}>
                {billable ? <Check aria-hidden className="size-3.5" /> : <CircleSlash aria-hidden className="size-3.5" />}
                {t(billable ? "billable" : "nonBillable")}
              </button>
              <SendButton busy={busy} disabled={busy || uploading || !!readOnly} hoursOnly={hoursOnly} minutes={minutes}
                options={thenOptions} onSend={(then) => submit(then)} />
            </div>
          </div>
        </div>
        {(error || textError || timeError) && (
          <p role="alert" className="mt-1.5 text-xs text-ax-danger">{error ?? timeError ?? textError}</p>
        )}
      </div>
    </form>
  );
});

function Tool({ label, icon: Icon, onClick, disabled }: { label: string; icon: typeof Bold; onClick: () => void; disabled?: boolean }) {
  return (
    <Tooltip content={label}>
      <button type="button" className={iconBtn} aria-label={label} onClick={onClick} disabled={disabled}><Icon aria-hidden className="size-4" /></button>
    </Tooltip>
  );
}

function EmojiButton({ onPick, disabled }: { onPick: (e: string) => void; disabled?: boolean }) {
  const t = useTranslations("desk.workspace.composer");
  const [popOpen, setPopOpen, popRef] = usePopover();
  return (
    <div ref={popRef} className="relative">
      <Tool label={t("emoji")} icon={Smile} disabled={disabled} onClick={() => setPopOpen((o) => !o)} />
      {popOpen && (
        <div role="dialog" aria-label={t("emoji")} className="ax-enter absolute bottom-full left-0 z-30 mb-2 grid w-64 grid-cols-8 gap-0.5 rounded-ax-lg border border-ax-border bg-ax-surface p-2 shadow-ax-pop">
          {EMOJIS.map((e) => (
            <button key={e} type="button" onClick={() => { onPick(e); setPopOpen(false); }} className="grid size-7 place-items-center rounded text-base hover:bg-ax-surface-2">{e}</button>
          ))}
        </div>
      )}
    </div>
  );
}

function MentionButton({ people, onPick, disabled }: { people: Person[]; onPick: (p: Person) => void; disabled?: boolean }) {
  const t = useTranslations("desk.workspace.composer");
  const [popOpen, setPopOpen, popRef] = usePopover();
  const [q, setQ] = useState("");
  const list = people.filter((p) => p.name.toLowerCase().includes(q.toLowerCase())).slice(0, 8);
  return (
    <div ref={popRef} className="relative">
      <Tool label={t("mention")} icon={AtSign} disabled={disabled} onClick={() => { setQ(""); setPopOpen((o) => !o); }} />
      {popOpen && (
        <div role="dialog" aria-label={t("mention")} className="ax-enter absolute bottom-full left-0 z-30 mb-2 w-60 rounded-ax-lg border border-ax-border bg-ax-surface p-1.5 shadow-ax-pop">
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("mentionSearch")}
            onKeyDown={(e) => { if (e.key === "Enter" && list[0]) { e.preventDefault(); onPick(list[0]); setPopOpen(false); } }}
            className="mb-1 w-full rounded-ax-sm border border-ax-border bg-ax-bg px-2.5 py-1.5 text-xs focus:border-ax-accent/60 focus:outline-none" />
          {list.length === 0 ? <p className="px-2.5 py-2 text-xs text-ax-muted">{t("mentionEmpty")}</p> : list.map((p) => (
            <button key={p.identityId} type="button" onClick={() => { onPick(p); setPopOpen(false); }}
              className="flex w-full items-center gap-2 rounded-ax-sm px-2.5 py-1.5 text-left text-sm hover:bg-ax-surface-2">
              <AtSign aria-hidden className="size-3.5 text-ax-muted" /><span className="truncate">{p.name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** "◷ Apontamento: [00:30 ▼]" — lista rápida, personalizado ou HH:MM digitado; data do trabalho opcional. */
function TimePicker({ value, onChange, minutes, invalid, required, inputRef, date, onDate, disabled }: {
  value: string; onChange: (v: string) => void; minutes: number | null; invalid: boolean; required: boolean;
  inputRef: React.RefObject<HTMLInputElement | null>; date: string; onDate: (d: string) => void; disabled?: boolean;
}) {
  const t = useTranslations("desk.workspace.composer");
  const [popOpen, setPopOpen, popRef] = usePopover();
  const pick = (m: number | null) => { onChange(m === null ? "" : clock(m)); setPopOpen(false); };
  const active = minutes !== null;
  return (
    <div ref={popRef} className="relative">
      <div className={`flex items-center rounded-full border pl-2.5 text-xs transition-colors focus-within:ring-2 focus-within:ring-ax-accent/20 ${invalid ? "border-ax-danger/60" : active ? "border-ax-accent/50 bg-ax-accent/10" : "border-ax-border bg-ax-surface-2"}`}>
        <Clock3 aria-hidden className={`size-3.5 flex-none ${active ? "text-ax-accent" : "text-ax-muted"}`} />
        <label htmlFor="composer-time" className={`ml-1.5 hidden font-medium sm:inline ${active ? "text-ax-text" : "text-ax-muted"}`}>
          {t("entry")}{required ? "" : ":"}
        </label>
        <input id="composer-time" ref={inputRef} value={value} disabled={disabled} autoComplete="off" inputMode="numeric"
          onChange={(e) => onChange(e.target.value)} onBlur={() => minutes && onChange(clock(minutes))}
          placeholder={t("noEntryShort")} aria-invalid={invalid} aria-label={t("time")}
          className="w-[4.6rem] bg-transparent px-1.5 py-1.5 text-center font-semibold tabular-nums placeholder:font-normal placeholder:text-ax-subtle focus:outline-none" />
        {date && <span className="mr-1 inline-flex items-center gap-1 text-ax-muted" title={t("date")}><CalendarDays aria-hidden className="size-3" />{date.slice(8, 10)}/{date.slice(5, 7)}</span>}
        <button type="button" aria-label={t("timeOptions")} aria-expanded={popOpen} disabled={disabled} onClick={() => setPopOpen((o) => !o)}
          className="grid h-full place-items-center rounded-r-full border-l border-ax-border px-2 py-1.5 text-ax-muted hover:text-ax-text">
          <ChevronDown aria-hidden className="size-3.5" />
        </button>
      </div>
      {popOpen && (
        <div role="listbox" aria-label={t("timeOptions")} className="ax-enter absolute bottom-full right-0 z-30 mb-2 w-56 rounded-ax-lg border border-ax-border bg-ax-surface p-1.5 text-sm shadow-ax-pop">
          <Option on={minutes === null} onClick={() => pick(null)}>{t("noEntry")}</Option>
          {PRESETS.map((m) => <Option key={m} on={minutes === m} onClick={() => pick(m)}><span className="tabular-nums">{formatDuration(m)}</span></Option>)}
          <Option on={minutes !== null && !PRESETS.includes(minutes)} onClick={() => { setPopOpen(false); onChange(value || ""); setTimeout(() => { inputRef.current?.focus(); inputRef.current?.select(); }, 0); }}>
            {t("custom")}<span className="ml-auto text-xs text-ax-subtle">HH:MM</span>
          </Option>
          <div className="mt-1.5 border-t border-ax-border px-2.5 pb-1 pt-2">
            <label className="flex items-center justify-between gap-2 text-xs text-ax-muted">
              <span className="inline-flex items-center gap-1.5"><CalendarDays aria-hidden className="size-3.5" />{t("date")}</span>
              <input type="date" value={date || today()} max={today()} onChange={(e) => onDate(e.target.value === today() ? "" : e.target.value)}
                className="rounded-ax-sm border border-ax-border bg-ax-bg px-1.5 py-1 text-xs text-ax-text [color-scheme:dark]" />
            </label>
          </div>
        </div>
      )}
    </div>
  );
}

function Option({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" role="option" aria-selected={on} onClick={onClick}
      className={`flex w-full items-center gap-2 rounded-ax-sm px-2.5 py-1.5 text-left transition-colors hover:bg-ax-surface-2 ${on ? "text-ax-accent" : "text-ax-text"}`}>
      <span className="flex min-w-0 flex-1 items-center gap-2">{children}</span>
      {on && <Check aria-hidden className="size-3.5 flex-none" />}
    </button>
  );
}

function SendButton({ busy, disabled, hoursOnly, minutes, options, onSend }: {
  busy: boolean; disabled: boolean; hoursOnly: boolean; minutes: number | null;
  options: ("pending_customer" | "resolved")[]; onSend: (then: Then) => void;
}) {
  const t = useTranslations("desk.workspace.composer");
  const [popOpen, setPopOpen, popRef] = usePopover();
  return (
    <div ref={popRef} className="relative flex">
      <button type="submit" disabled={disabled} title={t("shortcut")}
        className="inline-flex items-center gap-2 rounded-l-ax bg-ax-accent px-4 py-2 text-sm font-semibold text-ax-accent-contrast shadow-ax-accent transition-[filter] hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50">
        {busy ? <Spinner /> : hoursOnly ? <Check aria-hidden className="size-4" /> : <Send aria-hidden className="size-4" />}
        {hoursOnly ? t("submitHours") : t("send")}
        {!hoursOnly && minutes !== null && <span className="rounded bg-black/15 px-1.5 py-px text-xs tabular-nums">{clock(minutes)}</span>}
      </button>
      <button type="button" aria-label={t("sendOptions")} aria-expanded={popOpen} disabled={disabled} onClick={() => setPopOpen((o) => !o)}
        className="grid place-items-center rounded-r-ax border-l border-black/20 bg-ax-accent px-2 text-ax-accent-contrast transition-[filter] hover:brightness-110 disabled:opacity-50">
        <ChevronDown aria-hidden className="size-4" />
      </button>
      {popOpen && (
        <div role="menu" className="ax-enter absolute bottom-full right-0 z-30 mb-2 w-60 rounded-ax-lg border border-ax-border bg-ax-surface p-1.5 shadow-ax-pop">
          {options.map((o) => (
            <button key={o} type="button" role="menuitem" onClick={() => { setPopOpen(false); onSend(o); }}
              className="flex w-full items-center gap-2 rounded-ax-sm px-2.5 py-2 text-left text-sm hover:bg-ax-surface-2">
              {t(`thenOptions.${o}`)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
