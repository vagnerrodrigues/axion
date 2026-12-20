"use client";

import type { LucideIcon } from "lucide-react";
import { ArrowDownRight, ArrowUpRight, Info } from "lucide-react";
import { useId, type ReactNode } from "react";

/**
 * Peças visuais reutilizáveis do AXION (cartão, cabeçalho de painel, skeleton, tooltip,
 * variação, estado vazio, avatar). Cores, raios, sombras e tempos vêm só dos tokens.
 */

export const surface = "rounded-ax-xl border border-ax-border bg-ax-surface shadow-ax-card";
export const interactive =
  "transition-[border-color,background-color,transform,box-shadow] duration-200 ease-ax hover:border-ax-border-strong hover:bg-ax-surface-2";

export function Card({ as: Tag = "section", className = "", children, ...rest }:
  { as?: "section" | "div" | "article"; className?: string; children: ReactNode } & React.HTMLAttributes<HTMLElement>) {
  return <Tag className={`${surface} min-w-0 ${className}`} {...rest}>{children}</Tag>;
}

export function PanelHeader({ icon: Icon, title, action, accent }: { icon?: LucideIcon; title: ReactNode; action?: ReactNode; accent?: boolean }) {
  return (
    <header className="flex items-center gap-3">
      {Icon && <Icon aria-hidden className={`size-[18px] ${accent ? "text-ax-accent" : "text-ax-muted"}`} strokeWidth={2} />}
      <h2 className="flex-1 text-[15px] font-semibold tracking-tight">{title}</h2>
      {action}
    </header>
  );
}

export function Skeleton({ className = "" }: { className?: string }) {
  return <span aria-hidden className={`ax-skeleton block ${className}`} />;
}

/** Tooltip leve (hover e foco), sem biblioteca. O conteúdo também fica disponível a leitores de tela. */
export function Tooltip({ content, children, side = "top", className = "" }: { content: ReactNode; children: ReactNode; side?: "top" | "bottom"; className?: string }) {
  const id = useId();
  return (
    <span className={`group/tt relative inline-flex ${className}`} aria-describedby={id}>
      {children}
      <span role="tooltip" id={id}
        className={`pointer-events-none absolute left-1/2 z-30 w-max max-w-64 -translate-x-1/2 rounded-ax-sm bg-ax-surface-3 px-2.5 py-1.5 text-xs font-normal leading-snug text-ax-text opacity-0 shadow-ax-pop transition-opacity duration-150 group-hover/tt:opacity-100 group-focus-within/tt:opacity-100 ${side === "top" ? "bottom-full mb-2" : "top-full mt-2"}`}>
        {content}
      </span>
    </span>
  );
}

export function InfoTip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip content={children}>
      <button type="button" aria-label={label} className="grid size-5 place-items-center rounded-full text-current opacity-60 transition-opacity hover:opacity-100 focus-visible:opacity-100">
        <Info aria-hidden className="size-3.5" />
      </button>
    </Tooltip>
  );
}

/**
 * Variação contra o período anterior. `good` diz qual direção é boa (para cor);
 * "neutral" mostra a direção sem julgar. Sem base de comparação, não mostra nada.
 */
export function Delta({ value, good = "up", label, format = "pct", onAccent, stacked }:
  { value: number | null; good?: "up" | "down" | "neutral"; label?: string; format?: "pct" | "pp"; onAccent?: boolean; stacked?: boolean }) {
  if (value == null || !Number.isFinite(value)) return null;
  const up = value > 0, flat = Math.abs(value) < 0.005;
  const tone = onAccent ? "text-white" : flat || good === "neutral" ? "text-ax-muted" : (up === (good === "up")) ? "text-ax-success" : "text-ax-danger";
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  const n = Math.abs(value) * 100;
  const text = format === "pp" ? `${n.toFixed(n < 10 ? 1 : 0)} p.p.` : `${n.toFixed(n < 10 && n > 0 ? 1 : 0)}%`;
  return (
    <span className={`inline-flex whitespace-nowrap text-xs font-medium tabular-nums ${stacked ? "flex-col items-start gap-0.5" : "items-center gap-1"} ${tone}`}>
      <span className="inline-flex items-center gap-1">
        {!flat && <Icon aria-hidden className="size-3.5" strokeWidth={2.4} />}
        <span>{flat ? "=" : text}</span>
      </span>
      {label && <span className={`text-[11px] ${onAccent ? "text-white/75" : "font-normal text-ax-muted"}`}>{label}</span>}
    </span>
  );
}

export function EmptyState({ icon: Icon, title, body, compact }: { icon: LucideIcon; title: ReactNode; body?: ReactNode; compact?: boolean }) {
  return (
    <div className={`flex flex-col items-center justify-center text-center ${compact ? "gap-1.5 py-6" : "gap-2 py-10"}`}>
      <span className="grid size-10 place-items-center rounded-full border border-ax-border bg-ax-surface-2 text-ax-muted">
        <Icon aria-hidden className="size-[18px]" />
      </span>
      <p className="text-sm font-medium">{title}</p>
      {body && <p className="max-w-xs text-xs text-ax-muted">{body}</p>}
    </div>
  );
}

const AVATAR_TONES = [
  "bg-ax-accent/15 text-ax-accent ring-ax-accent/30",
  "bg-ax-info/15 text-ax-info ring-ax-info/30",
  "bg-ax-success/12 text-ax-success ring-ax-success/25",
  "bg-ax-surface-3 text-ax-text ring-ax-border-strong",
] as const;

export const initials = (name: string) =>
  name.replace(/[^\p{L}\p{N} ]/gu, " ").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";

/** Iniciais com tom estável por nome (mesmo cliente, mesma cor em qualquer tela). */
export function Avatar({ name, size = 32, tone }: { name: string; size?: number; tone?: number }) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  const cls = AVATAR_TONES[tone ?? h % AVATAR_TONES.length];
  return (
    <span aria-hidden style={{ width: size, height: size, fontSize: Math.round(size * 0.36) }}
      className={`grid flex-none place-items-center rounded-full font-semibold ring-1 ring-inset ${cls}`}>
      {initials(name)}
    </span>
  );
}
