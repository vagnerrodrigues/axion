import { FACE_TRIANGLES, FACE_VERTICES } from "./face-data.ts";

/** Geometria da cabeça, sem Three.js: rosto canônico + crânio costurado na borda + pescoço e ombros. */
export type Vec = [number, number, number];
export interface Mesh { v: Vec[]; t: [number, number, number][] }

export const RIGHT_EYE = [33, 246, 161, 160, 159, 158, 157, 173, 133, 155, 154, 153, 145, 144, 163, 7];
export const LEFT_EYE = [263, 466, 388, 387, 386, 385, 384, 398, 362, 382, 381, 380, 374, 373, 390, 249];
/** Linhas de feição, por índice da malha canônica: [índices, fechada, força]. */
export const FEATURES: readonly [number[], boolean, number][] = [
  [RIGHT_EYE, true, 1], [LEFT_EYE, true, 1],
  [[70, 63, 105, 66, 107], false, 0.45], [[300, 293, 334, 296, 336], false, 0.45],
  [[61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291], false, 0.9], [[61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291], false, 0.7],
  [[78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308], false, 0.4],
  [[129, 98, 97, 2, 326, 327, 358], false, 0.7], [[6, 197, 195, 5, 4], false, 0.35],
  [[234, 93, 132, 58, 172, 136, 150, 149, 176, 148, 152, 377, 400, 378, 379, 365, 397, 288, 361, 323, 454], false, 0.8],
];

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len = (a: Vec) => Math.hypot(a[0], a[1], a[2]);
const norm = (a: Vec): Vec => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const smooth = (a: number, b: number, x: number) => { const u = Math.max(0, Math.min(1, (x - a) / (b - a))); return u * u * (3 - 2 * u); };

/** Leve harmonização: mandíbula mais fina e olhos um pouco maiores. */
export function faceVertices(): Vec[] {
  const v: Vec[] = [];
  for (let i = 0; i < FACE_VERTICES.length; i += 3) v.push([FACE_VERTICES[i]! / 100, FACE_VERTICES[i + 1]! / 100, FACE_VERTICES[i + 2]! / 100]);
  for (const p of v) p[0] *= 1 - 0.11 * smooth(1, -8, p[1]);
  for (const ring of [RIGHT_EYE, LEFT_EYE]) {
    const c = eyeCenter(v, ring);
    for (const i of ring) { v[i]![0] = c[0] + (v[i]![0] - c[0]) * 1.07; v[i]![1] = c[1] + (v[i]![1] - c[1]) * 1.18; }
  }
  return v;
}
export function eyeCenter(v: Vec[], ring: number[]): Vec {
  const c: Vec = [0, 0, 0];
  for (const i of ring) for (let k = 0; k < 3; k++) c[k]! += v[i]![k]! / ring.length;
  return c;
}

/** Fecha o rosto: anéis que saem da borda da malha e convergem na nuca. */
export function headMesh(): Mesh {
  const v = faceVertices();
  const t: Mesh["t"] = [];
  for (let i = 0; i < FACE_TRIANGLES.length; i += 3) t.push([FACE_TRIANGLES[i]!, FACE_TRIANGLES[i + 1]!, FACE_TRIANGLES[i + 2]!]);
  // Arestas de borda: as que aparecem num sentido só.
  const edges = new Set(t.flatMap(([a, b, c]) => [`${a},${b}`, `${b},${c}`, `${c},${a}`]));
  const border = [...edges].map((e) => e.split(",").map(Number) as [number, number]).filter(([a, b]) => !edges.has(`${b},${a}`));
  const next = new Map(border);
  const loop = [border[0]![0]];
  for (let i = next.get(loop[0]!)!; i !== loop[0]; i = next.get(i)!) loop.push(i);

  const C: Vec = [0, 1, -2.6], back = norm([0, 0.08, -1]);
  const ellipsoid = (d: Vec) => 1 / Math.hypot(d[0] / 7.9, d[1] / (d[1] > 0 ? 10.3 : 6.6), d[2] / 9.2);
  let prev = loop;
  for (const s of [0.06, 0.13, 0.21, 0.31, 0.42, 0.54, 0.66, 0.78, 0.9]) {
    const ring = loop.map((i) => {
      const d0 = norm(sub(v[i]!, C)), r0 = len(sub(v[i]!, C));
      const om = Math.acos(Math.max(-1, Math.min(1, d0[0] * back[0] + d0[1] * back[1] + d0[2] * back[2])));
      const a = Math.sin((1 - s) * om) / Math.sin(om), b = Math.sin(s * om) / Math.sin(om);
      const d = norm([d0[0] * a + back[0] * b, d0[1] * a + back[1] * b, d0[2] * a + back[2] * b]);
      const r = r0 + (ellipsoid(d) - r0) * smooth(0, 0.4, s);
      v.push([C[0] + d[0] * r, C[1] + d[1] * r, C[2] + d[2] * r]);
      return v.length - 1;
    });
    for (let k = 0; k < loop.length; k++) {
      const j = (k + 1) % loop.length;
      t.push([prev[j]!, prev[k]!, ring[k]!], [prev[j]!, ring[k]!, ring[j]!]);
    }
    prev = ring;
  }
  const r = ellipsoid(back);
  const pole = v.push([C[0] + back[0] * r, C[1] + back[1] * r, C[2] + back[2] * r]) - 1;
  for (let k = 0; k < loop.length; k++) t.push([prev[(k + 1) % loop.length]!, prev[k]!, pole]);
  return { v, t };
}

/** Subdivisão de Loop (superfície suave a partir da malha de baixa resolução). Exige malha fechada. */
export function subdivide({ v, t }: Mesh): Mesh {
  const mid = new Map<string, { i: number; a: number; b: number; opposite: number[] }>();
  const neighbors = v.map(() => new Set<number>());
  const key = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);
  let n = v.length;
  for (const [a, b, c] of t) for (const [p, q, o] of [[a, b, c], [b, c, a], [c, a, b]] as const) {
    neighbors[p]!.add(q); neighbors[q]!.add(p);
    const k = key(p, q), m = mid.get(k) ?? { i: n++, a: p, b: q, opposite: [] };
    m.opposite.push(o); mid.set(k, m);
  }
  const mix = (parts: [number, number][]): Vec => {
    const out: Vec = [0, 0, 0];
    for (const [i, w] of parts) for (let k = 0; k < 3; k++) out[k]! += v[i]![k]! * w;
    return out;
  };
  const out: Vec[] = v.map((_, i) => {
    const nb = [...neighbors[i]!], m = nb.length;
    const beta = m === 3 ? 3 / 16 : 3 / (8 * m);
    return mix([[i, 1 - m * beta], ...nb.map((j) => [j, beta] as [number, number])]);
  });
  for (const e of mid.values()) {
    out[e.i] = e.opposite.length === 2 ? mix([[e.a, 0.375], [e.b, 0.375], [e.opposite[0]!, 0.125], [e.opposite[1]!, 0.125]]) : mix([[e.a, 0.5], [e.b, 0.5]]);
  }
  const at = (a: number, b: number) => mid.get(key(a, b))!.i;
  return { v: out, t: t.flatMap(([a, b, c]) => { const ab = at(a, b), bc = at(b, c), ca = at(c, a); return [[a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]] as Mesh["t"]; }) };
}

/** Pescoço e ombros: seções elípticas empilhadas. [y, raio x, raio z, centro z] */
export function bodyMesh(segments = 56): Mesh {
  const profile = [[-3, 4.2, 4.2, -3.4], [-6, 4.1, 4.3, -3.2], [-9, 4.1, 4.4, -3], [-11.5, 4.4, 4.5, -3], [-13.3, 5.4, 4.8, -3.3], [-14.6, 7.6, 5.2, -3.8], [-15.7, 11, 5.8, -4.2], [-17, 15, 6.4, -4.6], [-18.8, 18, 6.8, -5], [-21, 19.5, 7, -5], [-24, 20.5, 7, -5]] as const;
  const v: Vec[] = [], t: Mesh["t"] = [];
  profile.forEach(([y, rx, rz, z], row) => {
    for (let s = 0; s < segments; s++) {
      const a = (s / segments) * Math.PI * 2;
      v.push([Math.sin(a) * rx, y, z + Math.cos(a) * rz]);
      if (!row) continue;
      const i = (row - 1) * segments + s, j = (row - 1) * segments + ((s + 1) % segments);
      t.push([i, i + segments, j + segments], [i, j + segments, j]);
    }
  });
  return { v, t };
}

/** Gerador determinístico: o mesmo rosto em toda abertura. */
export function random(seed = 7) {
  return () => { seed = (seed + 0x6d2b79f5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
}

/** Pontos sorteados sobre a superfície, proporcionais à área. Devolve posição e normal (3 floats cada). */
export function sampleSurface({ v, t }: Mesh, normals: Vec[], count: number, rnd: () => number) {
  const areas = new Float64Array(t.length);
  let total = 0;
  t.forEach(([a, b, c], i) => {
    const p = sub(v[b]!, v[a]!), q = sub(v[c]!, v[a]!);
    total += len([p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]]);
    areas[i] = total;
  });
  const position = new Float32Array(count * 3), normal = new Float32Array(count * 3);
  for (let n = 0; n < count; n++) {
    const r = rnd() * total;
    let lo = 0, hi = t.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (areas[m]! < r) lo = m + 1; else hi = m; }
    const tri = t[lo]!, u = Math.sqrt(rnd()), w = rnd();
    const bary = [1 - u, u * (1 - w), u * w];
    for (let k = 0; k < 3; k++) {
      position[n * 3 + k] = bary[0]! * v[tri[0]]![k]! + bary[1]! * v[tri[1]]![k]! + bary[2]! * v[tri[2]]![k]!;
      normal[n * 3 + k] = bary[0]! * normals[tri[0]]![k]! + bary[1]! * normals[tri[1]]![k]! + bary[2]! * normals[tri[2]]![k]!;
    }
  }
  return { position, normal };
}

export function vertexNormals({ v, t }: Mesh): Vec[] {
  const out: Vec[] = v.map(() => [0, 0, 0]);
  for (const [a, b, c] of t) {
    const p = sub(v[b]!, v[a]!), q = sub(v[c]!, v[a]!);
    const f = [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
    for (const i of [a, b, c]) for (let k = 0; k < 3; k++) out[i]![k]! += f[k]!;
  }
  return out.map(norm);
}
