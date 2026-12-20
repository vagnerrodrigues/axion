"use client";

import type { ReactNode } from "react";

export interface DonutSlice { key: string; label: string; value: number; color: string }

/**
 * Rosca com 2px de respiro entre fatias (cor da superfície) e total no centro.
 * `active` destaca uma fatia (ligado à legenda pelo componente pai).
 */
export function DonutChart({ slices, size = 176, thickness = 22, center, active, onActive, ariaLabel }:
  { slices: DonutSlice[]; size?: number; thickness?: number; center: ReactNode; active?: string | null; onActive?: (k: string | null) => void; ariaLabel: string }) {
  const total = slices.reduce((s, x) => s + x.value, 0);
  const r = (size - thickness) / 2, c = size / 2, C = 2 * Math.PI * r;
  const gap = slices.filter((s) => s.value > 0).length > 1 ? 2.5 : 0;
  let acc = 0;
  return (
    <div className="relative grid flex-none place-items-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={ariaLabel} className="-rotate-90">
        <circle cx={c} cy={c} r={r} fill="none" stroke="var(--ax-surface-2)" strokeWidth={thickness} />
        {total > 0 && slices.map((s) => {
          const len = (s.value / total) * C;
          const off = acc;
          acc += len;
          if (s.value === 0) return null;
          const dim = active && active !== s.key;
          return (
            <circle key={s.key} cx={c} cy={c} r={r} fill="none" stroke={s.color}
              strokeWidth={active === s.key ? thickness + 4 : thickness}
              strokeDasharray={`${Math.max(0.01, len - gap)} ${C}`} strokeDashoffset={-off}
              className="cursor-pointer transition-[opacity,stroke-width] duration-200 ease-ax" opacity={dim ? 0.35 : 1}
              onPointerEnter={() => onActive?.(s.key)} onPointerLeave={() => onActive?.(null)}>
              <title>{`${s.label}: ${s.value}`}</title>
            </circle>
          );
        })}
      </svg>
      <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">{center}</div>
    </div>
  );
}
