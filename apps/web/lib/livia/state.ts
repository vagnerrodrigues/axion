/**
 * O que o globo da Lívia faz em cada estado, sem desenho nenhum (testável). A tela informa o estado real da
 * conversa; aqui ele vira intensidades que mudam devagar de um estado para o outro.
 */
export type GlobeState = "idle" | "listening" | "processing" | "speaking" | "executing" | "alert";

/** Volume e faixas de frequência (0 a 1) lidos de um AnalyserNode. */
export interface AudioFrame { level: number; low: number; mid: number; high: number }

export interface Look {
  spin: number; orbit: number; core: number; bright: number;
  /** Ondas sutis (escuta), ondas de fala, convergência e varredura (processando), conexões (executando). */
  ripple: number; waves: number; converge: number; scan: number; links: number;
}

export const LOOKS: Record<GlobeState, Look> = {
  idle: { spin: 0.05, orbit: 0.3, core: 0.55, bright: 0.7, ripple: 0, waves: 0, converge: 0, scan: 0, links: 0 },
  listening: { spin: 0.09, orbit: 0.55, core: 0.85, bright: 0.95, ripple: 1, waves: 0, converge: 0, scan: 0, links: 0 },
  processing: { spin: 0.16, orbit: 1.9, core: 1.35, bright: 1.05, ripple: 0, waves: 0, converge: 1, scan: 1, links: 0.2 },
  speaking: { spin: 0.09, orbit: 0.75, core: 1, bright: 1.05, ripple: 0, waves: 1, converge: 0, scan: 0, links: 0 },
  executing: { spin: 0.13, orbit: 1.55, core: 1.1, bright: 1.1, ripple: 0, waves: 0, converge: 0.25, scan: 0, links: 1 },
  alert: { spin: 0.04, orbit: 0.2, core: 0.4, bright: 0.55, ripple: 0, waves: 0, converge: 0, scan: 0, links: 0 },
};

const RATE = 3.2; // por segundo: a troca de estado leva cerca de um segundo

/** Aproxima o visual atual do estado pedido. `still` (movimento reduzido) troca na hora. */
export function approach(current: Look, state: GlobeState, dt: number, still = false): Look {
  const target = LOOKS[state], k = still ? 1 : 1 - Math.exp(-RATE * dt);
  for (const key of Object.keys(target) as (keyof Look)[]) current[key] += (target[key] - current[key]) * k;
  return current;
}

export interface Voice { level: number; low: number; mid: number; high: number }

/**
 * Suaviza o áudio: sobe rápido, desce devagar. Sem fluxo de áudio (`null`), não finge sincronia: quando ela
 * "fala" (resposta escrita ou voz do próprio aparelho) fica uma respiração lenta e constante.
 */
export function follow(current: Voice, audio: AudioFrame | null, state: GlobeState, time: number, dt: number): Voice {
  const soft = state === "speaking" ? 0.22 + 0.07 * Math.sin(time * 1.9) : 0;
  const target = audio ?? { level: soft, low: soft, mid: soft, high: soft * 0.5 };
  for (const key of ["level", "low", "mid", "high"] as const) {
    const to = Math.max(0, Math.min(1, target[key]));
    current[key] += (to - current[key]) * (1 - Math.exp(-(to > current[key] ? 22 : 6) * dt));
  }
  return current;
}

export type Quality = "high" | "low";

/** Aparelho modesto, tela pequena de toque ou renderização por software: menos partículas, sem brilho em pós-processo. */
export function quality(device: { cores?: number; memory?: number; touch?: boolean; width: number; renderer?: string }): Quality {
  if (/swiftshader|llvmpipe|software/i.test(device.renderer ?? "")) return "low";
  if ((device.cores ?? 8) <= 4 || (device.memory ?? 8) <= 4) return "low";
  return device.touch && device.width < 900 ? "low" : "high";
}

export interface Frame { width: number; height: number; top: number; bottom: number }

/** Enquadramento: cabe tudo na área livre do palco (sem os controles). Palco baixo mostra só o globo e as órbitas. */
export function frame({ width, height, top, bottom }: Frame) {
  const base = height >= 280;
  const box = base ? { w: 4.5, up: 1.5, down: 2.05 } : { w: 3.7, up: 1.3, down: 1.3 };
  const freeH = Math.max(80, height - top - bottom);
  const unit = Math.max((box.up + box.down) / freeH, box.w / Math.max(80, width)); // unidades de cena por pixel
  return { base, unit, centerY: (box.up - box.down) / 2, shift: top + freeH / 2 - height / 2 };
}
