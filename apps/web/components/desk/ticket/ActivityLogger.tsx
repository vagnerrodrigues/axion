"use client";

import { BadgeDollarSign, CalendarDays, Check, ChevronDown, ChevronUp, CircleSlash, Clock, Zap } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useRef, useState, type FormEvent } from "react";
import { Card, PanelHeader, Tooltip } from "@/components/ui/primitives";
import { api } from "@/lib/desk/api";
import { formatDuration, MAX_ENTRY_MINUTES, parseDuration } from "@/lib/desk/duration";
import { fieldCls, primaryBtn, Segmented, Spinner } from "./parts";

const QUICK = [15, 30, 60, 120];
const STEP = 15;
type Billing = "billable" | "nonBillable";

/** Data local de hoje (o servidor usa o fuso da organização quando a data vem vazia). */
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/**
 * Registrar atividade: descrição do trabalho + tempo + faturamento, num só passo.
 * Grava no mesmo apontamento (time_entries) usado pelo Business: banco de horas, fechamento e margem.
 */
export function ActivityLogger({ ticketId, readOnly, onLogged, notify }: {
  ticketId: string; readOnly?: boolean;
  onLogged: () => Promise<void>; notify: (tone: "success" | "error", text: string) => void;
}) {
  const t = useTranslations("desk.workspace.activity");
  const ids = { desc: useId(), time: useId(), date: useId(), hint: useId() };
  const [desc, setDesc] = useState("");
  const [time, setTime] = useState("");
  const [billing, setBilling] = useState<Billing>("billable");
  const [date, setDate] = useState("");
  const [showDate, setShowDate] = useState(false);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const descRef = useRef<HTMLTextAreaElement>(null);
  const timeRef = useRef<HTMLInputElement>(null);

  const minutes = parseDuration(time);
  const descError = touched && !desc.trim() ? t("descRequired") : null;
  const timeError = touched && minutes === null ? (time.trim() ? t("timeInvalid") : t("timeRequired")) : null;

  const step = (dir: 1 | -1) => {
    const cur = minutes ?? 0;
    const next = Math.min(MAX_ENTRY_MINUTES, Math.max(STEP, (Math.round(cur / STEP) + dir) * STEP));
    setTime(formatDuration(next));
  };

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    setTouched(true);
    if (!desc.trim()) { descRef.current?.focus(); return; }
    if (minutes === null) { timeRef.current?.focus(); return; }
    setBusy(true); setError(null);
    try {
      await api.post(`tickets/${ticketId}/time-entries`, {
        minutes, description: desc.trim(), billable: billing === "billable", workDate: date || undefined,
      });
      notify("success", t("logged", { time: formatDuration(minutes), billing: t(billing) }));
      setDesc(""); setTime(""); setTouched(false); setDate(""); setShowDate(false);
      await onLogged();
    } catch (err) {
      const code = (err as { code?: string }).code;
      setError(t(code === "period_closed" ? "periodClosed" : "error"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="p-5" aria-label={t("title")}>
      <PanelHeader icon={Zap} accent title={t("title")}
        action={<span className="hidden text-xs text-ax-muted sm:inline">{t("subtitle")}</span>} />
      <form onSubmit={submit} noValidate className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(250px,300px)]"
        onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) submit(); }}>
        <div className="flex flex-col">
          <label htmlFor={ids.desc} className="mb-1.5 text-xs font-medium text-ax-muted">{t("description")}</label>
          <textarea id={ids.desc} ref={descRef} value={desc} disabled={readOnly} onChange={(e) => setDesc(e.target.value)}
            placeholder={t("placeholder")} maxLength={2000} aria-invalid={!!descError} aria-describedby={descError ? `${ids.desc}-e` : undefined}
            className={`${fieldCls} min-h-[132px] flex-1 resize-y leading-relaxed ${descError ? "border-ax-danger/60" : ""}`} />
          {descError && <p id={`${ids.desc}-e`} className="mt-1 text-xs text-ax-danger">{descError}</p>}
        </div>

        <div className="flex flex-col gap-3.5">
          <div>
            <label htmlFor={ids.time} className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-ax-muted">
              <Clock aria-hidden className="size-3.5" />{t("time")}
            </label>
            <div className={`flex items-center rounded-ax-sm border bg-ax-bg transition-colors focus-within:border-ax-accent/60 focus-within:ring-2 focus-within:ring-ax-accent/20 ${timeError ? "border-ax-danger/60" : "border-ax-border hover:border-ax-border-strong"}`}>
              <input id={ids.time} ref={timeRef} value={time} disabled={readOnly} inputMode="text" autoComplete="off"
                onChange={(e) => setTime(e.target.value)} onBlur={() => minutes && setTime(formatDuration(minutes))}
                onKeyDown={(e) => { if (e.key === "ArrowUp") { e.preventDefault(); step(1); } if (e.key === "ArrowDown") { e.preventDefault(); step(-1); } }}
                placeholder={t("timePlaceholder")} aria-invalid={!!timeError} aria-describedby={ids.hint}
                className="min-w-0 flex-1 bg-transparent px-3 py-2 text-sm font-medium tabular-nums placeholder:font-normal placeholder:text-ax-subtle focus:outline-none" />
              <div className="flex flex-col border-l border-ax-border">
                <button type="button" aria-label={t("more")} onClick={() => step(1)} disabled={readOnly} className="px-2 py-0.5 text-ax-muted hover:text-ax-text"><ChevronUp aria-hidden className="size-3.5" /></button>
                <button type="button" aria-label={t("less")} onClick={() => step(-1)} disabled={readOnly} className="px-2 py-0.5 text-ax-muted hover:text-ax-text"><ChevronDown aria-hidden className="size-3.5" /></button>
              </div>
            </div>
            <p id={ids.hint} className={`mt-1 text-xs ${timeError ? "text-ax-danger" : "text-ax-subtle"}`}>
              {timeError ?? (minutes && time.trim() !== formatDuration(minutes) ? t("parsed", { time: formatDuration(minutes) }) : t("timeHint"))}
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {QUICK.map((q) => (
                <button key={q} type="button" disabled={readOnly} onClick={() => setTime(formatDuration(q))}
                  className={`rounded-full border px-2.5 py-0.5 text-xs tabular-nums transition-colors ${minutes === q ? "border-ax-accent/60 bg-ax-accent/10 text-ax-accent" : "border-ax-border text-ax-muted hover:border-ax-border-strong hover:text-ax-text"}`}>
                  {formatDuration(q)}
                </button>
              ))}
            </div>
          </div>

          <div>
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

          <div className="mt-auto">
            {error && <p role="alert" className="mb-2 text-xs text-ax-danger">{error}</p>}
            <Tooltip content={t("shortcut")} className="w-full">
              <button type="submit" className={`${primaryBtn} w-full`} disabled={busy || readOnly}>
                {busy ? <Spinner /> : <Check aria-hidden className="size-4" />}{t("submit")}
              </button>
            </Tooltip>
          </div>
        </div>
      </form>
    </Card>
  );
}
