"use client";

import { useId, useState, type PointerEvent } from "react";
import { niceScale, smoothPath, type Pt } from "./geometry";
import { useWidth } from "./useWidth";

export interface LineSeries { key: string; label: string; color: string; values: number[] }

/**
 * Linhas com área translúcida, grade discreta e mira com tooltip.
 * Um eixo só; a série principal é desenhada por último (fica por cima).
 * Uma tabela equivalente vai para leitores de tela.
 */
export function LineChart({ series, labels, tooltipLabels, height = 240, ariaLabel, dayHeader, format = String }:
  { series: LineSeries[]; labels: string[]; tooltipLabels?: string[]; height?: number; ariaLabel: string; dayHeader: string; format?: (v: number) => string }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const gid = useId();
  const [hover, setHover] = useState<number | null>(null);
  const n = labels.length;
  const { max, ticks } = niceScale(Math.max(1, ...series.flatMap((s) => s.values)));
  // Margem esquerda acompanha o maior rótulo do eixo (ex.: "1d 4h", "100%").
  const padL = Math.max(34, 12 + 6.5 * Math.max(...ticks.map((v) => format(v).length))), padR = 12, padT = 12, padB = 26;
  const iw = width - padL - padR, ih = height - padT - padB;
  const x = (i: number) => padL + (n <= 1 ? iw / 2 : (i / (n - 1)) * iw);
  const y = (v: number) => padT + ih - (v / max) * ih;
  // Rótulos do eixo x sem colisão: no máximo um a cada ~64px.
  const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(iw / 64))));

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    setHover(Math.max(0, Math.min(n - 1, Math.round(((px - padL) / iw) * (n - 1)))));
  };

  const tipLeft = hover == null ? 0 : Math.min(Math.max(x(hover), 80), width - 80);

  return (
    <div ref={ref} className="relative w-full min-w-0 overflow-hidden">
      <svg width={width} height={height} role="img" aria-label={ariaLabel} className="block max-w-full touch-pan-y select-none"
        onPointerMove={onMove} onPointerDown={onMove} onPointerLeave={() => setHover(null)}>
        <defs>
          {series.map((s) => (
            <linearGradient key={s.key} id={`${gid}-${s.key}`} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor={s.color} stopOpacity="0.22" />
              <stop offset="1" stopColor={s.color} stopOpacity="0" />
            </linearGradient>
          ))}
        </defs>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={padL} x2={width - padR} y1={y(t)} y2={y(t)} stroke="var(--ax-chart-grid)" strokeDasharray={t === 0 ? undefined : "3 4"} />
            <text x={padL - 8} y={y(t) + 3.5} textAnchor="end" className="fill-ax-subtle text-[10.5px] tabular-nums">{format(t)}</text>
          </g>
        ))}
        {labels.map((l, i) => (i % every === 0 || i === n - 1) && (n - 1 - i >= every || i === n - 1) ? (
          <text key={i} x={x(i)} y={height - 6} textAnchor={i === 0 ? "start" : i === n - 1 ? "end" : "middle"}
            className="fill-ax-subtle text-[10.5px] tabular-nums">{l}</text>
        ) : null)}
        {hover != null && <line x1={x(hover)} x2={x(hover)} y1={padT} y2={padT + ih} stroke="var(--ax-border-strong)" />}
        {[...series].reverse().map((s) => {
          const pts: Pt[] = s.values.map((v, i) => [x(i), y(v)]);
          const d = smoothPath(pts);
          return (
            <g key={s.key}>
              <path d={`${d} L${x(n - 1)},${padT + ih} L${x(0)},${padT + ih} Z`} fill={`url(#${gid}-${s.key})`} />
              <path d={d} fill="none" stroke={s.color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
              {/* Ponto final e ponto sob a mira, com anel da superfície para destacar sobre as linhas. */}
              {(hover != null ? [hover] : [n - 1]).map((i) => (
                <circle key={i} cx={x(i)} cy={y(s.values[i] ?? 0)} r={4} fill={s.color} stroke="var(--ax-surface)" strokeWidth={2} />
              ))}
            </g>
          );
        })}
      </svg>
      {hover != null && (
        <div className="pointer-events-none absolute top-0 z-10 -translate-x-1/2 rounded-ax-sm bg-ax-surface-3 px-3 py-2 text-xs shadow-ax-pop"
          style={{ left: tipLeft }}>
          <p className="mb-1 font-medium">{tooltipLabels?.[hover] ?? labels[hover]}</p>
          {series.map((s) => (
            <p key={s.key} className="flex items-center gap-2 text-ax-muted">
              <span className="size-2 rounded-full" style={{ background: s.color }} />
              <span className="flex-1">{s.label}</span>
              <span className="pl-3 font-semibold tabular-nums text-ax-text">{format(s.values[hover] ?? 0)}</span>
            </p>
          ))}
        </div>
      )}
      <table className="sr-only">
        <caption>{ariaLabel}</caption>
        <thead><tr><th>{dayHeader}</th>{series.map((s) => <th key={s.key}>{s.label}</th>)}</tr></thead>
        <tbody>{labels.map((l, i) => <tr key={i}><td>{tooltipLabels?.[i] ?? l}</td>{series.map((s) => <td key={s.key}>{format(s.values[i] ?? 0)}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}
