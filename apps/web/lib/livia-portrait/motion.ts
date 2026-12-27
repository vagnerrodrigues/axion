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

/** Região (px da imagem) e alcance dos campos de movimento em `public/livia/motion.png` (ADR-052). */
export const FIELD = { x: 136, y: -12, size: 672, range: 64, count: 6 } as const;

export interface Pose {
  /** Cabeça: -1..1 é o alcance dos campos (cerca de 14° de giro, 11° de aceno e de inclinação). */
  yaw: number; pitch: number; roll: number;
  /** O cabelo segue a cabeça com um pequeno atraso. */
  hairYaw: number; hairPitch: number; hairRoll: number;
  lean: number; sway: number; breath: number;
  blink: number; gazeX: number; gazeY: number;
  smile: number; brow: number; open: number; wide: number; holo: number;
}

export const restPose = (): Pose => ({
  yaw: 0, pitch: 0, roll: 0, hairYaw: 0, hairPitch: 0, hairRoll: 0, lean: 0, sway: 0, breath: 0,
  blink: 0, gazeX: 0, gazeY: 0, smile: 0.2, brow: 0, open: 0, wide: 0, holo: 0,
});

interface Input { state: GlobeState; level: number; viseme: Viseme | null; still: boolean }

/** Mola sem solavanco: acelera e desacelera sozinha. `damping` < 1 passa um pouco do ponto (cabelo). */
function spring(rate: number, damping = 1) {
  let value = 0, speed = 0;
  return (target: number, dt: number) => {
    // passos curtos: estável mesmo quando um quadro atrasa
    for (let left = dt; left > 0; left -= 1 / 120) {
      const h = Math.min(left, 1 / 120);
      speed += ((target - value) * rate * rate - 2 * damping * rate * speed) * h;
      value += speed * h;
    }
    return value;
  };
}

type Mode = "idle" | "listening" | "thinking" | "speaking";
type Gesture = "center" | "shift" | "tilt" | "nod" | "lean" | "posture";
// o que ela tende a fazer em cada estado (pesos) e de quanto em quanto tempo (s)
const HABITS: Record<Mode, { every: [number, number]; does: [Gesture, number][] }> = {
  idle: { every: [1.8, 4.5], does: [["center", 28], ["shift", 42], ["tilt", 12], ["posture", 12], ["lean", 6]] },
  listening: { every: [1.4, 3.4], does: [["nod", 32], ["tilt", 24], ["center", 18], ["shift", 20], ["lean", 6]] },
  thinking: { every: [2, 4], does: [["shift", 45], ["center", 40], ["tilt", 15]] },
  speaking: { every: [0.9, 2.4], does: [["shift", 45], ["nod", 22], ["tilt", 15], ["center", 14], ["posture", 4]] },
};

/**
 * O comportamento da Lívia. Nada é um ciclo: cada gesto, olhada e piscada tem hora, duração e força
 * sorteadas, e cabeça, olhos e piscadas correm em relógios separados. `step` devolve a pose do quadro.
 */
export function animator(random: () => number = Math.random) {
  const pose = restPose();
  const between = (a: number, b: number) => a + random() * (b - a);
  const either = () => (random() < 0.5 ? -1 : 1);

  let time = 0, mode: Mode = "idle";
  let nextGesture = 1.5, nextBlink = between(1, 3), nextGlance = between(2, 5), nextSaccade = 0.6;
  let blinkStart = -1, blinkLength = 0.18;
  const rest = { yaw: 0, pitch: 0, roll: 0, lean: 0, sway: 0 };
  let holdUntil = 0; // fim da inclinação ou do aproximar: depois volta ao centro
  let nods = 0, nodStart = 0, nodLength = 0.5, nodDepth = 0;
  let away: [number, number] = [0, 0], awayUntil = 0, fixation: [number, number] = [0, 0];

  const head = { yaw: spring(3.6), pitch: spring(4.2), roll: spring(3), lean: spring(1.8), sway: spring(1.4) };
  const hair = { yaw: spring(5, 0.45), pitch: spring(5.5, 0.5), roll: spring(4.5, 0.4) };

  function gesture(kind: Gesture) {
    if (kind === "center") Object.assign(rest, { yaw: 0, pitch: 0, roll: 0, lean: mode === "listening" ? 0.012 : 0 });
    else if (kind === "shift") {
      const reach = mode === "speaking" ? 0.75 : 0.6;
      // sempre um movimento que se percebe: sorteia o lado e uma força mínima
      const move = () => either() * between(0.35, 1) * reach;
      Object.assign(rest, { yaw: move(), pitch: move() * 0.6, roll: move() * 0.7, sway: between(-9, 9) });
    } else if (kind === "tilt") {
      rest.roll = either() * between(0.5, mode === "listening" ? 0.9 : 0.7);
      holdUntil = time + between(1.4, 3.5);
    } else if (kind === "lean") {
      rest.lean = mode === "idle" ? between(-0.018, 0.018) : between(0.014, 0.028);
      holdUntil = time + between(2, 5);
    } else if (kind === "posture") rest.sway = either() * between(6, 12);
    else {
      nods = random() < 0.55 ? 1 : random() < 0.8 ? 2 : 3;
      nodStart = time;
      nodLength = between(0.42, 0.62);
      nodDepth = between(0.45, mode === "listening" ? 0.85 : 0.65);
    }
  }

  function enter(next: Mode) {
    mode = next;
    if (next === "listening") { gesture(random() < 0.6 ? "tilt" : "center"); rest.lean = between(0.018, 0.028); away = [0, 0]; awayUntil = 0; }
    if (next === "thinking") {
      // pensa olhando um pouco para o lado e para cima, e volta
      const side = either();
      away = [side * between(2.6, 3.8), -between(1.2, 2.4)];
      awayUntil = time + between(1, 2.2);
      Object.assign(rest, { yaw: -side * between(0.45, 0.65), pitch: -between(0.25, 0.45), roll: side * between(0.3, 0.6), lean: -0.012 });
    }
    if (next === "speaking") { awayUntil = 0; rest.lean = 0.004; }
    nextGesture = time + between(1, 2.2);
  }

  return function step(dt: number, { state, level, viseme, still }: Input): Pose {
    time += dt;
    const next: Mode = state === "listening" ? "listening" : state === "speaking" ? "speaking"
      : state === "processing" || state === "executing" ? "thinking" : "idle";
    if (next !== mode) enter(next);
    const speaking = state === "speaking";

    const mouth = speaking ? mouthShape(level, viseme) : { open: 0, wide: 0 };
    const ease = (key: "open" | "wide" | "smile" | "brow" | "holo", to: number, rate: number) => { pose[key] += (to - pose[key]) * (1 - Math.exp(-rate * dt)); };
    ease("open", mouth.open, mouth.open > pose.open ? 34 : 22);
    ease("wide", mouth.wide, 20);
    ease("holo", mode === "thinking" ? 1 : 0, 4);
    if (still) {
      // redução de movimento: só a boca acompanha o áudio e a luz troca de estado
      Object.assign(pose, { ...restPose(), open: pose.open, wide: pose.wide, holo: pose.holo });
      return pose;
    }

    if (time >= nextGesture) {
      const { every, does } = HABITS[mode];
      let pick = random() * does.reduce((sum, [, w]) => sum + w, 0);
      gesture(does.find(([, w]) => (pick -= w) <= 0)?.[0] ?? "center");
      nextGesture = time + between(...every);
    }
    if (holdUntil && time >= holdUntil) { holdUntil = 0; rest.roll *= 0.15; rest.lean = 0; }

    let nod = 0;
    if (nods) {
      const t = (time - nodStart) / nodLength;
      if (t >= 1) { nods--; nodStart = time; nodDepth *= 0.65; }
      else nod = Math.sin(Math.PI * t) ** 2 * nodDepth;
    }

    pose.yaw = head.yaw(rest.yaw, dt);
    pose.pitch = head.pitch(rest.pitch + nod + (speaking ? level * 0.35 : 0), dt);
    pose.roll = head.roll(rest.roll, dt);
    pose.lean = head.lean(rest.lean, dt);
    pose.sway = head.sway(rest.sway, dt);
    pose.hairYaw = hair.yaw(pose.yaw, dt);
    pose.hairPitch = hair.pitch(pose.pitch, dt);
    pose.hairRoll = hair.roll(pose.roll, dt);
    // respiração: ritmo que varia devagar, sem repetir igual
    pose.breath = (Math.sin(time * 1.5 + 0.8 * Math.sin(time * 0.23)) * 0.5 + 0.5) * (5 + 1.2 * Math.sin(time * 0.11));

    if (time >= nextBlink) {
      blinkStart = time;
      blinkLength = between(0.15, 0.24);
      nextBlink = time + (random() < 0.12 ? blinkLength + 0.1 : between(1.8, mode === "listening" ? 6.5 : 5.5));
    }
    const phase = (time - blinkStart) / blinkLength;
    // fecha depressa, abre mais devagar
    pose.blink = blinkStart < 0 || phase >= 1 ? 0 : phase < 0.4 ? Math.sin((phase / 0.4) * (Math.PI / 2)) : Math.cos(((phase - 0.4) / 0.6) * (Math.PI / 2));

    if (time >= nextSaccade) {
      // pequenos saltos em torno da câmera: o foco passeia entre os olhos e a boca de quem olha
      fixation = [between(-1, 1) * (mode === "speaking" ? 0.6 : 1), between(-0.4, 0.5)];
      nextSaccade = time + between(0.5, 2.2);
    }
    if (time >= nextGlance) {
      // de vez em quando desvia e volta; quase sempre mantém o contato visual
      if (mode !== "listening" || random() < 0.3) { away = [either() * between(1.8, 3.2), between(-1.2, 0.8)]; awayUntil = time + between(0.35, 0.9); }
      nextGlance = time + between(mode === "thinking" ? 1.5 : 4, mode === "thinking" ? 3 : 10);
    }
    const look = time < awayUntil ? away : fixation;
    // os olhos compensam o giro da cabeça e continuam na pessoa
    const k = 1 - Math.exp(-28 * dt);
    pose.gazeX += (look[0] + pose.yaw * 2.6 - pose.gazeX) * k;
    pose.gazeY += (look[1] - pose.pitch * 1.8 - pose.gazeY) * k;

    ease("smile", mode === "listening" ? 0.45 : speaking ? 0.3 : mode === "thinking" || state === "alert" ? 0 : 0.22, 2.5);
    ease("brow", mode === "listening" ? 1.4 : speaking ? level * level * 5 : mode === "thinking" ? 1.1 : 0, 6);
    return pose;
  };
}
