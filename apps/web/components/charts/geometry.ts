/** Geometria compartilhada pelos gráficos SVG do AXION (sem dependência externa). */

export type Pt = [number, number];

/** Curva suave (Catmull-Rom → Bézier) que não ultrapassa os pontos no eixo y (monotone-ish). */
export function smoothPath(pts: Pt[], tension = 0.18): string {
  if (pts.length === 0) return "";
  if (pts.length === 1) return `M${pts[0]![0]},${pts[0]![1]}`;
  let d = `M${pts[0]![0]},${pts[0]![1]}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i]!, p1 = pts[i]!, p2 = pts[i + 1]!, p3 = pts[i + 2] ?? p2;
    const lo = Math.min(p1[1], p2[1]), hi = Math.max(p1[1], p2[1]);
    const c1: Pt = [p1[0] + (p2[0] - p0[0]) * tension, clamp(p1[1] + (p2[1] - p0[1]) * tension, lo, hi)];
    const c2: Pt = [p2[0] - (p3[0] - p1[0]) * tension, clamp(p2[1] - (p3[1] - p1[1]) * tension, lo, hi)];
    d += ` C${c1[0]},${c1[1]} ${c2[0]},${c2[1]} ${p2[0]},${p2[1]}`;
  }
  return d;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Máximo "redondo" do eixo e os ticks (0, ¼, ½, ¾, 1 de uma escala 1-2-2.5-5-10). */
export function niceScale(max: number, ticks = 4): { max: number; ticks: number[] } {
  if (max <= 0) return { max: ticks, ticks: Array.from({ length: ticks + 1 }, (_, i) => i) };
  const raw = max / ticks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  const step2 = Number.isInteger(step) ? step : Math.ceil(step);
  return { max: step2 * ticks, ticks: Array.from({ length: ticks + 1 }, (_, i) => i * step2) };
}
