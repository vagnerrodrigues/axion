"use client";

import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Sparkline } from "@/components/charts/Sparkline";
import { InfoTip, Skeleton } from "@/components/ui/primitives";
import { Link } from "@/i18n/navigation";

export interface KpiCardProps {
  icon: LucideIcon;
  label: string;
  value: ReactNode;
  /** Linha de contexto abaixo do nome (ex.: "8 sem responsável"). */
  sub?: ReactNode;
  delta?: ReactNode;
  trend?: number[];
  trendLabel?: string;
  info: string;
  infoLabel: string;
  href?: string;
  tone?: "accent" | "danger" | "success" | "warning" | "neutral";
  /** Sem fonte de dados ainda: valor e tendência dão lugar a um aviso. */
  unavailable?: ReactNode;
}

const ICON_TONE = {
  accent: "text-white",
  danger: "text-ax-danger bg-ax-danger/12",
  success: "text-ax-success bg-ax-success/12",
  warning: "text-ax-warning bg-ax-warning/12",
  neutral: "text-ax-muted bg-ax-surface-3",
} as const;

/** Indicador do painel. O primeiro (accent) ganha o laranja; os demais ficam no grafite. */
export function KpiCard({ icon: Icon, label, value, sub, delta, trend, trendLabel, info, infoLabel, href, tone = "neutral", unavailable }: KpiCardProps) {
  const accent = tone === "accent";
  const body = (
    <>
      {accent && <span aria-hidden className="pointer-events-none absolute -right-10 -top-16 size-44 rounded-full bg-white/10 blur-2xl" />}
      <div className="relative flex items-start justify-between">
        <span className={`grid size-9 place-items-center rounded-ax ${accent ? "bg-white/15 text-white" : ICON_TONE[tone]}`}>
          <Icon aria-hidden className="size-[18px]" strokeWidth={2.1} />
        </span>
        <span className={`relative z-10 ${accent ? "text-white/80" : "text-ax-subtle"}`}><InfoTip label={infoLabel}>{info}</InfoTip></span>
      </div>
      <div className="mt-4">
        {unavailable ? (
          <p className={`text-[26px] font-semibold leading-none tracking-tight ${accent ? "text-white/70" : "text-ax-subtle"}`}>—</p>
        ) : (
          <p className="text-[24px] font-semibold leading-none tracking-tight tabular-nums sm:text-[28px]">{value}</p>
        )}
        <p className={`mt-2 text-[13px] font-medium ${accent ? "text-white/90" : "text-ax-text/85"}`}>
          {/* Link "esticado": o cartão inteiro é clicável sem aninhar o botão de ajuda dentro do link. */}
          {href ? <Link href={href} className="rounded-sm after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:rounded-ax-xl focus-visible:after:ring-2 focus-visible:after:ring-ax-focus">{label}</Link> : label}
        </p>
        {!unavailable && sub && <p className={`mt-1 truncate text-xs ${accent ? "text-white/75" : "text-ax-muted"}`}>{sub}</p>}
      </div>
      <div className="relative mt-auto flex min-h-8 items-end justify-between gap-2 pt-3">
        <div className={`min-w-0 text-xs ${accent ? "text-white/80" : "text-ax-muted"}`}>
          {unavailable ? <p className="leading-snug">{unavailable}</p> : delta}
        </div>
        {!unavailable && trend && trend.length > 1 && (
          <span className="hidden flex-none lg:block" title={trendLabel}>
            <Sparkline values={trend} width={68} height={28} color={accent ? "#ffffff" : tone === "danger" ? "var(--ax-danger)" : "var(--ax-chart-2)"} />
          </span>
        )}
      </div>
    </>
  );
  const cls = `group relative flex min-h-[150px] flex-col overflow-hidden sm:min-h-[168px] rounded-ax-xl border p-3.5 sm:p-4 transition-[transform,border-color,box-shadow,background-color] duration-200 ease-ax ${
    accent
      ? "border-ax-accent/60 bg-[linear-gradient(140deg,var(--ax-accent)_0%,var(--ax-accent-2)_100%)] text-white shadow-ax-accent"
      : "border-ax-border bg-ax-surface shadow-ax-card"}`;
  const hover = href ? `hover:-translate-y-0.5 ${accent ? "hover:brightness-105" : "hover:border-ax-border-strong hover:bg-ax-surface-2"}` : accent ? "" : "hover:border-ax-border-strong";
  return <div className={`${cls} ${hover}`}>{body}</div>;
}

export function KpiSkeleton() {
  return (
    <div className="flex min-h-[150px] flex-col rounded-ax-xl sm:min-h-[168px] border border-ax-border bg-ax-surface p-4">
      <Skeleton className="size-9 rounded-ax" />
      <Skeleton className="mt-4 h-7 w-20" />
      <Skeleton className="mt-2 h-3.5 w-28" />
      <div className="mt-auto flex items-end justify-between pt-3"><Skeleton className="h-3 w-16" /><Skeleton className="h-6 w-20" /></div>
    </div>
  );
}
