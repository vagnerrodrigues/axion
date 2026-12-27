/**
 * Lógica pura do retrato animado da Lívia: enquadramento e quanto cada parte do rosto se move em cada
 * estado. Medidas em pixels da imagem `public/livia/portrait.webp` (960 × 941).
 */
import type { Viseme } from "../ai-assistant/visemes";
import type { GlobeState } from "../livia/state";

export const IMAGE = { width: 960, height: 941, faceX: 471 } as const;
/** Anel holográfico atrás da personagem. */
export const RING = { x: 471, y: 345, r: 420 } as const;

export interface Framing { scale: number; x: number; y: number }

/**
 * Onde a imagem entra no palco (px CSS). Rosto sempre no centro; o logotipo do uniforme fica acima dos
 * controles (`bottom`). Palco baixo (painel minimizado) mostra só o rosto.
 */
export function framing(width: number, height: number, bottom = 0): Framing {
  if (height < 280) {
    const scale = height / 520;
    return { scale, x: width / 2 - IMAGE.faceX * scale, y: height / 2 - 340 * scale };
  }
  // celular: o rosto tem prioridade sobre o logotipo
  const fit = height < 520 ? height / 760 : (height - bottom - 8) / 800;
  const scale = Math.min(fit, width / 640);
  // encostada no rodapé, sem deixar o logotipo (y = 800 na imagem) atrás dos controles
  const floor = height - IMAGE.height * scale;
  const y = Math.max(4, height < 520 ? floor : Math.min(floor, height - bottom - 8 - 800 * scale));
  return { scale, x: width / 2 - IMAGE.faceX * scale, y };
}

export interface MouthShape { open: number; wide: number }

// abertura em px no centro do lábio; largura: + estica (I), - arredonda (U)
const SHAPES: Record<Viseme, [number, number]> = {
  sil: [0, 0], A: [17, 0], E: [11, 0.07], I: [7, 0.1], O: [14, -0.14], U: [8, -0.2],
  MBP: [0, 0], FV: [3, 0.02], TDN: [6, 0.02], S: [4, 0.07], KG: [7, 0], R: [6, -0.03],
};

/** Boca pedida pelo áudio real. Sem áudio, fechada: não finge que está falando. */
export function mouthShape(level: number, viseme: Viseme | null): MouthShape {
  const loud = Math.max(0, Math.min(1, level));
  if (loud < 0.02) return { open: 0, wide: 0 };
  if (!viseme) return { open: 15 * loud, wide: 0 };
  const [open, wide] = SHAPES[viseme];
  return { open: open * (0.45 + 0.55 * Math.min(1, loud * 2)), wide };
}

export interface Pose {
  blink: number; gazeX: number; gazeY: number;
  headX: number; headY: number; tilt: number; breath: number;
  smile: number; brow: number; open: number; wide: number; holo: number;
}

export const restPose = (): Pose => ({ blink: 0, gazeX: 0, gazeY: 0, headX: 0, headY: 0, tilt: 0, breath: 0, smile: 0.2, brow: 0, open: 0, wide: 0, holo: 0 });

interface Input { state: GlobeState; level: number; viseme: Viseme | null; still: boolean }

const BLINK = 0.18; // s

/** Guarda o tempo das piscadas e do olhar; `step` devolve a pose do quadro. */
export function animator(random: () => number = Math.random) {
  const pose = restPose();
  let time = 0, blinkAt = 2, gazeAt = 1, gazeTarget = [0, 0];
  const ease = (key: keyof Pose, to: number, rate: number, dt: number) => { pose[key] += (to - pose[key]) * (1 - Math.exp(-rate * dt)); };

  return function step(dt: number, { state, level, viseme, still }: Input): Pose {
    time += dt;
    const listening = state === "listening", thinking = state === "processing" || state === "executing", speaking = state === "speaking";

    if (time >= blinkAt + BLINK) blinkAt = time + (random() < 0.12 ? 0.12 : (listening ? 3 : 2.4) + random() * 3);
    const phase = (time - blinkAt) / BLINK;
    pose.blink = !still && phase > 0 && phase < 1 ? Math.min(1, Math.sin(Math.PI * phase) * 1.25) : 0;

    if (time >= gazeAt) {
      // sempre perto da câmera: ela conversa olhando para a pessoa
      const reach = listening ? 1.6 : thinking ? 2.4 : speaking ? 0.6 : 1.1;
      gazeTarget = [(random() - 0.5) * 2 * reach, (random() - 0.5) * reach * 0.5 - (thinking ? 1 : 0)];
      gazeAt = time + 0.7 + random() * (listening ? 1.2 : 2.5);
    }
    ease("gazeX", still ? 0 : gazeTarget[0]!, 30, dt);
    ease("gazeY", still ? 0 : gazeTarget[1]!, 30, dt);

    // cabeça: deriva lenta; ouvindo acena de leve, falando acompanha a voz
    const move = still ? 0 : 1;
    const nod = listening ? Math.max(0, Math.sin(time * 1.35)) ** 8 * 4 : 0;
    ease("headX", move * (Math.sin(time * 0.43) * 1.6 + Math.sin(time * 0.91) * 0.7), 6, dt);
    ease("headY", move * (Math.sin(time * 0.57) * 0.9 + nod + (speaking ? level * 3 : 0)), 8, dt);
    ease("tilt", move * (Math.sin(time * 0.31) * 0.004 + (speaking ? Math.sin(time * 1.7) * 0.003 : 0)), 4, dt);
    pose.breath = move * (Math.sin(time * 1.45) * 0.5 + 0.5) * 2.2;

    ease("smile", listening ? 0.55 : speaking ? 0.35 : thinking || state === "alert" ? 0 : 0.2, 4, dt);
    ease("brow", listening ? 1.8 : speaking ? level * 3.5 : thinking ? 1 : 0, 6, dt);
    const mouth = speaking ? mouthShape(level, viseme) : { open: 0, wide: 0 };
    ease("open", mouth.open, mouth.open > pose.open ? 34 : 22, dt);
    ease("wide", mouth.wide, 20, dt);
    ease("holo", thinking ? 1 : 0, 4, dt);
    return pose;
  };
}
