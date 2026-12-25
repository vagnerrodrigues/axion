/**
 * Formatos de boca estimados pelo TEXTO falado, distribuídos pela duração do áudio. É uma aproximação: os
 * serviços de voz usados não informam o instante de cada fonema, então não é sincronia fonética precisa.
 */
export type Viseme = "sil" | "A" | "E" | "I" | "O" | "U" | "MBP" | "FV" | "TDN" | "S" | "KG" | "R";
export interface Timeline { at(progress: number): Viseme }

const LETTERS: Record<string, [Viseme, number]> = {
  a: ["A", 1.4], e: ["E", 1.2], i: ["I", 1.1], y: ["I", 1], o: ["O", 1.3], u: ["U", 1.1], w: ["U", 0.9],
  m: ["MBP", 0.9], b: ["MBP", 0.8], p: ["MBP", 0.8], f: ["FV", 0.9], v: ["FV", 0.9],
  t: ["TDN", 0.7], d: ["TDN", 0.7], n: ["TDN", 0.7], l: ["TDN", 0.7], r: ["R", 0.6],
  s: ["S", 1], z: ["S", 0.9], x: ["S", 1], j: ["S", 0.9], c: ["KG", 0.7], g: ["KG", 0.7], k: ["KG", 0.7], q: ["KG", 0.7],
};

export function timeline(text: string): Timeline {
  const clean = text.toLowerCase().replace(/ç/g, "s").normalize("NFD").replace(/\p{M}/gu, "")
    .replace(/ch|sh/g, "x").replace(/lh/g, "l").replace(/nh/g, "n").replace(/ph/g, "f").replace(/(rr|ss)/g, (m) => m[0]!)
    .replace(/qu(?=[ei])/g, "k").replace(/gu(?=[ei])/g, "g").replace(/c(?=[ei])/g, "s").replace(/g(?=[ei])/g, "j").replace(/h/g, "");
  const units: [Viseme, number][] = [];
  for (const ch of clean) {
    if (LETTERS[ch]) units.push(LETTERS[ch]);
    else if (/\d/.test(ch)) units.push(["TDN", 0.8], ["E", 1.4], ["I", 1]); // número: várias sílabas por dígito
    else if (/[.!?;:,…]/.test(ch)) units.push(["sil", 2.2]);
    else if (/\s/.test(ch)) units.push(["sil", 0.15]);
  }
  while (units.at(-1)?.[0] === "sil") units.pop(); // o silêncio final do áudio é cortado por quem toca
  let total = 0;
  const ends = units.map(([, d]) => (total += d));
  return {
    at(progress) {
      if (!units.length || progress < 0 || progress >= 1) return "sil";
      const t = progress * total;
      let lo = 0, hi = ends.length - 1;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (ends[mid]! > t) hi = mid; else lo = mid + 1; }
      return units[lo]![0];
    },
  };
}

/** Onde a fala começa e termina dentro do áudio (segundos), para não mexer a boca no silêncio das pontas. */
export function spoken(samples: Float32Array, rate: number): [number, number] {
  let a = 0, b = samples.length - 1;
  while (a < b && Math.abs(samples[a]!) < 0.02) a++;
  while (b > a && Math.abs(samples[b]!) < 0.02) b--;
  return [a / rate, (b + 1) / rate];
}
