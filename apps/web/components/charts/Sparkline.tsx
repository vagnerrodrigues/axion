"use client";

import { useId } from "react";
import { smoothPath, type Pt } from "./geometry";

/**
 * Minigráfico de tendência. Decorativo para leitores de tela: o valor e a variação
 * já aparecem em texto no cartão; `label` descreve a série no title.
 */
export function Sparkline({ values, color = "var(--ax-chart-1)", width = 96, height = 32, label, fill = true }:
  { values: number[]; color?: string; width?: number; height?: number; label?: string; fill?: boolean }) {
  const id = useId();
  if (values.length < 2) return null;
  const max = Math.max(...values), min = Math.min(0, ...values);
  const span = max - min || 1;
  const pad = 3;
  const pts: Pt[] = values.map((v, i) => [
    +(pad + (i / (values.length - 1)) * (width - pad * 2)).toFixed(2),
    +(height - pad - ((v - min) / span) * (height - pad * 2)).toFixed(2),
  ]);
  const line = smoothPath(pts);
  const last = pts.at(-1)!;
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="overflow-visible" role={label ? "img" : undefined}
      aria-hidden={label ? undefined : true} aria-label={label}>
      {fill && (
        <>
          <defs>
            <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor={color} stopOpacity="0.28" />
              <stop offset="1" stopColor={color} stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d={`${line} L${last[0]},${height} L${pts[0]![0]},${height} Z`} fill={`url(#${id})`} />
        </>
      )}
      <path d={line} fill="none" stroke={color} strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={last[0]} cy={last[1]} r={2.5} fill={color} />
    </svg>
  );
}
