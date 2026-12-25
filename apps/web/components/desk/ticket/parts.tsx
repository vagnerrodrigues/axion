"use client";

import { Check, CircleAlert, Loader2, type LucideIcon } from "lucide-react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { Fragment, useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { Priority, Status } from "@/lib/desk/api";

/** Peças da estação de trabalho do chamado (menus, avisos, alternadores, texto formatado). */

export const PRIORITY_DOT: Record<Priority, string> = {
  critical: "bg-ax-danger", high: "bg-ax-accent", medium: "bg-ax-warning", low: "bg-ax-subtle",
};
export const PRIORITY_PILL: Record<Priority, string> = {
  critical: "border-ax-danger/40 bg-ax-danger/10 text-ax-danger",
  high: "border-ax-accent/40 bg-ax-accent/10 text-ax-accent",
  medium: "border-ax-warning/35 bg-ax-warning/10 text-ax-warning",
  low: "border-ax-border bg-ax-surface-2 text-ax-muted",
};
export function statusTone(s: Status) {
  if (s === "resolved" || s === "closed") return { dot: "bg-ax-success", pill: "border-ax-success/35 bg-ax-success/10 text-ax-success" };
  if (s === "cancelled") return { dot: "bg-ax-subtle", pill: "border-ax-border bg-ax-surface-2 text-ax-muted" };
  if (s === "new") return { dot: "bg-ax-info", pill: "border-ax-info/35 bg-ax-info/10 text-ax-info" };
  if (s === "open") return { dot: "bg-ax-success", pill: "border-ax-success/35 bg-ax-success/10 text-ax-success" };
  return { dot: "bg-ax-warning", pill: "border-ax-warning/35 bg-ax-warning/10 text-ax-warning" };
}

export const fieldCls =
  "w-full rounded-ax-sm border border-ax-border bg-ax-bg px-3 py-2 text-sm text-ax-text placeholder:text-ax-subtle transition-colors duration-150 hover:border-ax-border-strong focus:border-ax-accent/60 focus:outline-none focus:ring-2 focus:ring-ax-accent/20";
export const primaryBtn =
  "inline-flex items-center justify-center gap-2 rounded-ax bg-ax-accent px-4 py-2 text-sm font-semibold text-ax-accent-contrast shadow-ax-accent transition-[filter,transform] duration-150 hover:brightness-110 active:translate-y-px disabled:cursor-not-allowed disabled:opacity-50 disabled:shadow-none";
export const secondaryBtn =
  "inline-flex items-center justify-center gap-2 rounded-ax border border-ax-border bg-ax-surface-2 px-3 py-2 text-sm font-medium text-ax-text transition-colors duration-150 hover:border-ax-border-strong hover:bg-ax-surface-3 disabled:cursor-not-allowed disabled:opacity-50";
export const iconBtn =
  "grid size-8 place-items-center rounded-ax-sm text-ax-muted transition-colors duration-150 hover:bg-ax-surface-2 hover:text-ax-text disabled:opacity-40";

export const Spinner = ({ className = "size-4" }: { className?: string }) => <Loader2 aria-hidden className={`${className} animate-spin`} />;

/* ------------------------------------------------------------------ */
/* Menu suspenso acessível (teclado, Esc, clique fora).                */
/* ------------------------------------------------------------------ */
export interface MenuItem { key: string; label: ReactNode; icon?: LucideIcon; onSelect: () => void; checked?: boolean; danger?: boolean; disabled?: boolean; hint?: ReactNode }

export function Menu({ trigger, items, label, align = "right", width = "w-60", buttonClass = secondaryBtn, header }:
  { trigger: ReactNode; items: (MenuItem | "sep")[]; label: string; align?: "left" | "right"; width?: string; buttonClass?: string; header?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setOpen(false); btn.current?.focus(); }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const els = [...(box.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]:not([disabled])") ?? [])];
        const i = els.indexOf(document.activeElement as HTMLButtonElement);
        els[(i + (e.key === "ArrowDown" ? 1 : -1) + els.length) % els.length]?.focus();
      }
    };
    addEventListener("pointerdown", onDown);
    addEventListener("keydown", onKey);
    box.current?.querySelector<HTMLButtonElement>("[role=menuitem]:not([disabled])")?.focus();
    return () => { removeEventListener("pointerdown", onDown); removeEventListener("keydown", onKey); };
  }, [open]);

  return (
    <div ref={box} className="relative">
      <button ref={btn} type="button" className={buttonClass} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
        aria-label={label} onClick={() => setOpen((o) => !o)}>
        {trigger}
      </button>
      {open && (
        <div id={id} role="menu" aria-label={label}
          className={`ax-enter absolute top-full z-50 mt-2 max-h-80 overflow-auto rounded-ax-lg border border-ax-border bg-ax-surface p-1.5 shadow-ax-pop ${width} ${align === "right" ? "right-0" : "left-0"}`}>
          {header}
          {items.map((it, i) => it === "sep" ? <hr key={`s${i}`} className="my-1.5 border-ax-border" /> : (
            <button key={it.key} type="button" role="menuitem" disabled={it.disabled}
              onClick={() => { setOpen(false); it.onSelect(); }}
              className={`flex w-full items-center gap-2.5 rounded-ax-sm px-2.5 py-2 text-left text-sm transition-colors duration-100 hover:bg-ax-surface-2 focus:bg-ax-surface-2 focus:outline-none disabled:opacity-40 ${it.danger ? "text-ax-danger" : "text-ax-text"}`}>
              {it.icon && <it.icon aria-hidden className={`size-4 flex-none ${it.danger ? "" : "text-ax-muted"}`} />}
              <span className="min-w-0 flex-1 truncate">{it.label}</span>
              {it.hint && <span className="text-xs text-ax-muted">{it.hint}</span>}
              {it.checked && <Check aria-hidden className="size-4 flex-none text-ax-accent" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Avisos rápidos (sucesso/erro) num único live region.                 */
/* ------------------------------------------------------------------ */
export interface Toast { id: number; tone: "success" | "error"; text: string }

export function useToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const seq = useRef(0);
  const push = useCallback((tone: Toast["tone"], text: string) => {
    const id = ++seq.current;
    setToasts((ts) => [...ts.slice(-2), { id, tone, text }]);
    setTimeout(() => setToasts((ts) => ts.filter((x) => x.id !== id)), tone === "error" ? 6000 : 3500);
  }, []);
  return { toasts, push };
}

export function Toasts({ toasts }: { toasts: Toast[] }) {
  return (
    <div aria-live="polite" role="status" className="pointer-events-none fixed left-1/2 top-4 z-[60] flex w-[min(92vw,420px)] -translate-x-1/2 flex-col gap-2">
      {toasts.map((t) => (
        <p key={t.id} className={`ax-enter pointer-events-auto flex items-start gap-2.5 rounded-ax-lg border bg-ax-surface px-4 py-3 text-sm shadow-ax-pop ${t.tone === "success" ? "border-ax-success/40" : "border-ax-danger/50"}`}>
          {t.tone === "success"
            ? <Check aria-hidden className="mt-0.5 size-4 flex-none text-ax-success" />
            : <CircleAlert aria-hidden className="mt-0.5 size-4 flex-none text-ax-danger" />}
          {t.text}
        </p>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Alternador de duas ou mais opções (rádio visual).                    */
/* ------------------------------------------------------------------ */
export function Segmented<V extends string>({ value, onChange, options, label, size = "md" }:
  { value: V; onChange: (v: V) => void; label: string; size?: "sm" | "md";
    options: { value: V; label: ReactNode; icon?: LucideIcon; tone?: "accent" | "warning" | "neutral"; count?: number }[] }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-ax border border-ax-border bg-ax-bg p-0.5">
      {options.map((o) => {
        const on = o.value === value;
        const tone = o.tone === "warning" ? "bg-ax-warning/15 text-ax-warning ring-1 ring-inset ring-ax-warning/40"
          : o.tone === "neutral" ? "bg-ax-surface-3 text-ax-text ring-1 ring-inset ring-ax-border-strong"
          : "bg-ax-accent text-ax-accent-contrast";
        return (
          <button key={o.value} type="button" role="radio" aria-checked={on} onClick={() => onChange(o.value)}
            className={`inline-flex items-center gap-1.5 rounded-[7px] font-medium transition-colors duration-150 ${size === "sm" ? "px-2.5 py-1 text-xs" : "px-3 py-1.5 text-sm"} ${on ? tone : "text-ax-muted hover:text-ax-text"}`}>
            {o.icon && <o.icon aria-hidden className="size-3.5" />}
            {o.label}
            {o.count != null && <span className={`tabular-nums ${on ? "opacity-80" : "text-ax-subtle"}`}>{o.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Data e hora curtas: "Hoje, 10:32" / "Ontem, 18:00" / "12/12, 09:10". */
/* ------------------------------------------------------------------ */
export function useWhen() {
  const format = useFormatter();
  const t = useTranslations("desk.workspace");
  const now = useNow({ updateInterval: 60_000 });
  return (iso: string) => {
    const d = new Date(iso);
    const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((day(now) - day(d)) / 86_400_000);
    const time = format.dateTime(d, { timeStyle: "short" });
    if (diff === 0) return t("today", { time });
    if (diff === 1) return t("yesterday", { time });
    const date = format.dateTime(d, d.getFullYear() === now.getFullYear() ? { day: "2-digit", month: "2-digit" } : { dateStyle: "short" });
    return `${date}, ${time}`;
  };
}

/* ------------------------------------------------------------------ */
/* Markdown mínimo e seguro (sem HTML): **negrito**, *itálico*, `código`, */
/* listas com "- " e links http(s). O resto é texto puro.                */
/* ------------------------------------------------------------------ */
const INLINE = /(\*\*[^*\n]+\*\*|\*[^*\n]+\*|`[^`\n]+`|https?:\/\/[^\s<>()]+)/g;

/** Destaca "@Nome" dos citados; só nomes conhecidos, o resto continua texto puro. */
function withMentions(text: string, mentions: string[]): ReactNode {
  if (!mentions.length) return text;
  const names = [...mentions].sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return text.split(new RegExp(`(@(?:${names.join("|")}))(?![\\p{L}\\p{N}_])`, "giu")).map((part, i) =>
    i % 2 ? <strong key={i} className="font-semibold underline decoration-dotted underline-offset-2">{part}</strong> : part);
}

function inline(text: string, onAccent = false, mentions: string[] = []): ReactNode[] {
  return text.split(INLINE).map((part, i) => {
    if (i % 2 === 0) return <Fragment key={i}>{withMentions(part, mentions)}</Fragment>;
    if (part.startsWith("**")) return <strong key={i} className="font-semibold">{part.slice(2, -2)}</strong>;
    if (part.startsWith("`")) return <code key={i} className={`rounded px-1 py-0.5 font-mono text-[0.85em] ${onAccent ? "bg-black/15" : "bg-ax-surface-3"}`}>{part.slice(1, -1)}</code>;
    if (part.startsWith("*")) return <em key={i}>{part.slice(1, -1)}</em>;
    return <a key={i} href={part} target="_blank" rel="noopener noreferrer nofollow"
      className={onAccent ? "break-all font-medium underline underline-offset-2" : "break-all text-ax-accent underline-offset-2 hover:underline"}>{part}</a>;
  });
}

/** onAccent: texto sobre o balão laranja (links e código com contraste próprio). */
export function RichText({ text, className = "", onAccent = false, mentions }: { text: string; className?: string; onAccent?: boolean; mentions?: string[] }) {
  const blocks: ReactNode[] = [];
  let list: string[] = [];
  const flush = () => {
    if (list.length) blocks.push(<ul key={`l${blocks.length}`} className="my-1 list-disc space-y-0.5 pl-5">{list.map((li, i) => <li key={i}>{inline(li, onAccent, mentions)}</li>)}</ul>);
    list = [];
  };
  text.split("\n").forEach((line) => {
    const m = /^\s*[-•*]\s+(.*)$/.exec(line);
    if (m) { list.push(m[1]!); return; }
    flush();
    blocks.push(line.trim() ? <p key={`p${blocks.length}`}>{inline(line, onAccent, mentions)}</p> : <div key={`b${blocks.length}`} className="h-2" />);
  });
  flush();
  return <div className={`break-words leading-relaxed ${className}`}>{blocks}</div>;
}

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** Duração em relógio para o apontamento: 30 → "00:30", 90 → "01:30". */
export const clock = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

/** 2h15min, 3d 4h, 25min. */
export function formatLeft(ms: number) {
  const min = Math.max(0, Math.round(Math.abs(ms) / 60_000));
  const d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), m = min % 60;
  if (d) return h ? `${d}d ${h}h` : `${d}d`;
  if (h) return m ? `${h}h${String(m).padStart(2, "0")}min` : `${h}h`;
  return `${m}min`;
}

/** Popover simples ancorado (clique fora e Esc fecham). */
export function usePopover() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    addEventListener("pointerdown", onDown);
    addEventListener("keydown", onKey);
    return () => { removeEventListener("pointerdown", onDown); removeEventListener("keydown", onKey); };
  }, [open]);
  return [open, setOpen, ref] as const;
}
