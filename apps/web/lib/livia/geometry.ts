import { LAND_B64, LAND_H, LAND_W } from "./land.ts";

/** Sorteio com semente: o globo tem a mesma cara em toda visita. */
export function seeded(seed = 11) {
  return () => (seed = (seed * 48271) % 2147483647) / 2147483647;
}

export type V3 = [number, number, number];

/** Latitude e longitude em graus para um ponto da esfera; longitude 0 olha para a câmera (+z). */
export function onSphere(lat: number, lon: number, r = 1): V3 {
  const a = (lat * Math.PI) / 180, o = (lon * Math.PI) / 180;
  return [r * Math.cos(a) * Math.sin(o), r * Math.sin(a), r * Math.cos(a) * Math.cos(o)];
}

let mask: Uint8Array | null = null;
export function isLand(lat: number, lon: number) {
  mask ??= Uint8Array.from(atob(LAND_B64), (c) => c.charCodeAt(0));
  const y = Math.min(LAND_H - 1, Math.floor(((90 - lat) / 180) * LAND_H));
  const x = Math.min(LAND_W - 1, Math.floor(((lon + 180) / 360) * LAND_W));
  const k = y * LAND_W + x;
  return !!(mask[k >> 3]! & (1 << (k & 7)));
}

/** `samples` pontos espalhados por igual (espiral de Fibonacci), separados em terra e mar. */
export function continents(samples: number) {
  const land: number[] = [], sea: number[] = [];
  const golden = 180 * (3 - Math.sqrt(5));
  for (let i = 0; i < samples; i++) {
    const lat = (Math.asin(1 - (2 * (i + 0.5)) / samples) * 180) / Math.PI;
    const lon = ((((i * golden) % 360) + 540) % 360) - 180;
    (isLand(lat, lon) ? land : sea).push(...onSphere(lat, lon));
  }
  return { land: new Float32Array(land), sea: new Float32Array(sea) };
}

const dist = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Arco entre dois pontos, um pouco acima da superfície, em `steps` segmentos. */
export function arc(a: V3, b: V3, lift: number, steps: number): V3[] {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    const p: V3 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
    const r = (1 + lift * Math.sin(Math.PI * t)) / (Math.hypot(...p) || 1);
    return [p[0] * r, p[1] * r, p[2] * r] as V3;
  });
}

/** Malha de conexões: nós em terra ligados aos vizinhos, e alguns saltos longos para a comunicação entre sistemas. */
export function network(nodes: number, random = seeded()) {
  const points: V3[] = [];
  for (let tries = 0; points.length < nodes && tries < nodes * 40; tries++) {
    const lat = (Math.asin(random() * 2 - 1) * 180) / Math.PI, lon = random() * 360 - 180;
    if (isLand(lat, lon) || random() < 0.08) points.push(onSphere(lat, lon, 1.004));
  }
  const seen = new Set<string>(), links: [V3, V3][] = [], jumps: [V3, V3][] = [];
  points.forEach((p, i) => {
    points.map((q, j) => [j, dist(p, q)] as const).filter(([j, d]) => j !== i && d < 0.62).sort((a, b) => a[1] - b[1]).slice(0, 3).forEach(([j]) => {
      const key = i < j ? `${i}-${j}` : `${j}-${i}`;
      if (!seen.has(key)) { seen.add(key); links.push([p, points[j]!]); }
    });
  });
  for (let tries = 0; jumps.length < 18 && tries < 600; tries++) {
    const a = points[Math.floor(random() * points.length)]!, b = points[Math.floor(random() * points.length)]!;
    const d = dist(a, b);
    if (d > 0.7 && d < 1.55) jumps.push([a, b]);
  }
  return { points, links, jumps };
}
