import type { Viseme } from "./visemes.ts";

/**
 * O comportamento da personagem, sem desenho nenhum: a cada quadro devolve o que olhos, rosto, cabeça, ombros
 * e aros devem fazer. Quem renderiza (engine.ts) só aplica. Nada aqui é um ciclo fixo: os momentos de olhar,
 * piscar e mudar de postura são sorteados, e todo movimento passa por mola amortecida (acelera e freia).
 */
export type CharacterState = "idle" | "listening" | "thinking" | "speaking" | "executing" | "alert";

export interface Pose {
  /** Pesos dos morph targets do modelo (nomes ARKit). */
  face: Record<string, number>;
  /** Rotação da cabeça em radianos: inclinação para baixo, giro, tombo. */
  head: [number, number, number];
  /** Olhar de cada olho, de -1 a 1 (x para a direita da tela, y para cima). L é o olho esquerdo dela (direita da tela). */
  gazeL: [number, number]; gazeR: [number, number];
  /** Elevação de cada ombro (esquerda e direita da tela) e balanço do tronco. */
  shoulders: [number, number]; sway: number;
  /** Energia dos aros, velocidade da órbita, pulso de processamento, volume da voz e azul da pele (0 a 1, salvo a órbita). */
  rings: number; orbit: number; pulse: number; voice: number; light: number; breath: number;
}
export interface Input {
  state: CharacterState; time: number; dt: number; level: number; pointer: [number, number] | null;
  viseme?: Viseme | null; still?: boolean;
}

const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const ease = (v: number) => v * v * (3 - 2 * v);

type Mouth = Partial<Record<"jawOpen" | "mouthFunnel" | "mouthPucker" | "mouthStretch" | "mouthPress" | "mouthRollLower" | "mouthRollUpper" | "mouthLowerDown" | "mouthUpperUp" | "mouthShrugUpper", number>>;
export const SHAPES: Record<Viseme, Mouth> = {
  sil: {},
  A: { jawOpen: 0.5, mouthLowerDown: 0.3, mouthUpperUp: 0.12 },
  E: { jawOpen: 0.27, mouthStretch: 0.35, mouthLowerDown: 0.32, mouthUpperUp: 0.2 },
  I: { jawOpen: 0.15, mouthStretch: 0.5, mouthLowerDown: 0.25, mouthUpperUp: 0.25 },
  O: { jawOpen: 0.36, mouthFunnel: 0.65, mouthPucker: 0.25 },
  U: { jawOpen: 0.16, mouthFunnel: 0.35, mouthPucker: 0.75 },
  MBP: { mouthPress: 0.55, mouthRollLower: 0.3, mouthRollUpper: 0.2 },
  FV: { jawOpen: 0.07, mouthRollLower: 0.75, mouthUpperUp: 0.3 },
  TDN: { jawOpen: 0.2, mouthLowerDown: 0.25, mouthStretch: 0.1 },
  S: { jawOpen: 0.07, mouthStretch: 0.35, mouthLowerDown: 0.22, mouthUpperUp: 0.18, mouthShrugUpper: 0.1 },
  KG: { jawOpen: 0.24, mouthLowerDown: 0.15 },
  R: { jawOpen: 0.2, mouthFunnel: 0.2, mouthLowerDown: 0.15 },
};
const MOUTH = ["jawOpen", "mouthFunnel", "mouthPucker", "mouthStretch", "mouthPress", "mouthRollLower", "mouthRollUpper", "mouthLowerDown", "mouthUpperUp", "mouthShrugUpper"] as const;

export function createBehavior(random: () => number = Math.random) {
  const between = (a: number, b: number) => a + random() * (b - a);
  const around = (size: number) => (random() * 2 - 1) * size;

  const springs: Record<string, { x: number; v: number }> = {};
  /** Mola com amortecimento crítico: sai devagar, chega devagar, sem passar do ponto. */
  const spring = (name: string, target: number, stiffness: number, dt: number) => {
    const s = (springs[name] ??= { x: target, v: 0 });
    for (let left = dt; left > 0; left -= 1 / 120) {
      const h = Math.min(left, 1 / 120);
      s.v += (stiffness * (target - s.x) - 2 * Math.sqrt(stiffness) * s.v) * h;
      s.x += s.v * h;
    }
    return s.x;
  };
  const eased: Record<string, number> = {};
  const toward = (name: string, target: number, rate: number, dt: number) => {
    const v = (eased[name] ?? 0) + (target - (eased[name] ?? 0)) * Math.min(1, dt * rate);
    return (eased[name] = target === 0 && v < 0.004 ? 0 : v);
  };

  // piscada: fecha rápido, às vezes segura, abre mais devagar; um olho sai um pouco depois do outro
  let nextBlink = between(0.8, 2.5), blink = { at: -9, close: 0.07, hold: 0, open: 0.15, lag: 0 };
  const startBlink = (t: number) => {
    const slow = random() < 0.1;
    blink = {
      at: t, close: slow ? 0.13 : 0.07, hold: slow ? between(0.18, 0.4) : random() < 0.2 ? between(0.02, 0.07) : 0,
      open: slow ? 0.26 : between(0.12, 0.18), lag: around(random() < 0.12 ? 0.08 : 0.022),
    };
    nextBlink = t + (random() < 0.13 ? between(0.3, 0.5) : 1.6 + random() ** 1.6 * 5.2);
  };
  const lid = (age: number) => {
    if (age < 0) return 0;
    if (age < blink.close) return ease(age / blink.close);
    if (age < blink.close + blink.hold) return 1;
    return ease(clamp(1 - (age - blink.close - blink.hold) / blink.open));
  };

  let nextFocus = 0.6, focus: [number, number] = [0, 0];
  let nextMicro = 0.3, micro = [0, 0, 0, 0, 0, 0];
  let nextPose = 2, pose = [0, 0, 0];
  let nextShoulder = 3, shoulder = [0, 0, 0];
  let previous: CharacterState | null = null, average = 0;

  return ({ state, time: t, dt, level, pointer, viseme, still }: Input): Pose => {
    const thinking = state === "thinking", speaking = state === "speaking", listening = state === "listening", alert = state === "alert", executing = state === "executing";
    const changed = previous !== null && previous !== state;
    if (changed) { nextFocus = t; nextPose = t + between(0.1, 0.4); }
    previous = state;

    // olhar: foco (onde olha) + microssacadas (os dois juntos) + tremor próprio de cada olho
    if (t >= nextFocus) {
      const before = focus;
      if (thinking) {
        const side = before[0] > 0 ? -1 : 1;
        focus = random() < 0.75 ? [side * between(0.35, 0.6), between(0.25, 0.55)] : [around(0.25), -between(0.2, 0.35)];
        nextFocus = t + between(0.8, 2.1);
      } else if (listening || alert) {
        focus = [around(0.04), around(0.03)];
        nextFocus = t + between(1.2, 3);
      } else if (executing) {
        focus = [around(0.3), -between(0.05, 0.2)]; // confere o que está fazendo
        nextFocus = t + between(0.5, 1.2);
      } else {
        const away = random() < (speaking ? 0.2 : 0.35);
        focus = away ? [around(speaking ? 0.28 : 0.38), around(0.18)]
          : pointer && !speaking && random() < 0.5 ? [pointer[0] * 0.5, pointer[1] * 0.35] : [around(0.04), around(0.03)];
        nextFocus = t + (away ? between(0.45, 1.1) : between(1.4, 4.2));
      }
      if (Math.hypot(focus[0] - before[0], focus[1] - before[1]) > 0.32 && random() < 0.45 && t - blink.at > 0.8) nextBlink = t;
    }
    if (t >= nextMicro) {
      nextMicro = t + between(0.18, 1.1);
      micro = [around(0.05), around(0.035), around(0.014), around(0.01), around(0.014), around(0.01)];
    }
    if (changed && thinking) nextBlink = t;
    if (t >= nextBlink) startBlink(t);

    const gaze = (name: string, i: 0 | 1, own: number) => still ? 0 : spring(name, focus[i]! + micro[i]! + own, 420, dt);
    const gazeL: [number, number] = [gaze("lx", 0, micro[2]!), gaze("ly", 1, micro[3]!)];
    const gazeR: [number, number] = [gaze("rx", 0, micro[4]!), gaze("ry", 1, micro[5]!)];
    const gx = (gazeL[0] + gazeR[0]) / 2, gy = (gazeL[1] + gazeR[1]) / 2;

    const lidL = still ? 0 : lid(t - blink.at - Math.max(0, blink.lag)), lidR = still ? 0 : lid(t - blink.at - Math.max(0, -blink.lag));

    // boca: o formato vem do texto (quando há), a força vem do volume. Sem volume, fecha.
    const volume = speaking && !still ? clamp((level - 0.03) * 2.1) ** 0.8 : 0;
    const strength = volume > 0.02 ? 0.45 + 0.55 * clamp(volume * 1.4) : 0;
    const shape = viseme ? SHAPES[viseme] : { jawOpen: 0.42 * volume, mouthLowerDown: 0.25 * volume, mouthUpperUp: 0.1 * volume };
    const mouth = Object.fromEntries(MOUTH.map((name) => {
      const target = (shape[name] ?? 0) * (viseme ? strength : volume ? 1 : 0);
      return [name, toward(name, target, name === "mouthPress" ? 34 : target > (eased[name] ?? 0) ? 24 : 17, dt)];
    })) as Record<(typeof MOUTH)[number], number>;

    // ênfase: quando a voz sobe acima da própria média, sobrancelhas e cabeça acompanham
    average += (volume - average) * Math.min(1, dt * 1.6);
    const stress = still ? 0 : spring("stress", clamp((volume - average) * 2.2), 60, dt);

    const brow = spring("brow", alert ? 0.45 : listening ? 0.28 : speaking ? 0.06 + stress * 0.3 : 0, 30, dt);
    const frown = spring("frown", thinking ? 0.34 : 0, 18, dt);
    const askew = spring("askew", thinking ? Math.sign(focus[0] || 1) * 0.14 : 0, 12, dt);
    const wide = spring("wide", alert ? 0.38 : listening ? 0.16 : 0, 30, dt);
    const smile = spring("smile", listening ? 0.07 : speaking ? 0.05 : 0, 10, dt);
    const press = spring("press", thinking ? 0.16 : 0, 14, dt);
    const squint = spring("squint", thinking ? 0.22 : executing ? 0.14 : speaking ? 0.05 + stress * 0.12 : 0, 20, dt);
    const cheek = toward("cheek", strength ? 0.08 + (mouth.mouthStretch ?? 0) * 0.5 : 0, 9, dt);
    const both = (name: string, v: number) => ({ [`${name}_L`]: clamp(v), [`${name}_R`]: clamp(v) });
    const face: Record<string, number> = {
      eyeBlink_L: lidL, eyeBlink_R: lidR,
      eyeWide_L: wide * (1 - lidL), eyeWide_R: wide * (1 - lidR),
      eyeSquint_L: clamp(squint), eyeSquint_R: clamp(squint),
      eyeLookUp_L: clamp(gazeL[1]), eyeLookUp_R: clamp(gazeR[1]), eyeLookDown_L: clamp(-gazeL[1]), eyeLookDown_R: clamp(-gazeR[1]),
      eyeLookOut_L: clamp(gazeL[0]), eyeLookIn_R: clamp(gazeR[0]), eyeLookIn_L: clamp(-gazeL[0]), eyeLookOut_R: clamp(-gazeR[0]),
      jawOpen: mouth.jawOpen, mouthFunnel: mouth.mouthFunnel, mouthPucker: mouth.mouthPucker,
      ...both("mouthStretch", mouth.mouthStretch), ...both("mouthPress", mouth.mouthPress + press),
      mouthRollLower: mouth.mouthRollLower, mouthRollUpper: mouth.mouthRollUpper, mouthShrugUpper: mouth.mouthShrugUpper,
      ...both("mouthLowerDown", mouth.mouthLowerDown), ...both("mouthUpperUp", mouth.mouthUpperUp),
      ...both("mouthSmile", smile), ...both("cheekRaiser", cheek),
      browInnerUp_L: clamp(brow), browInnerUp_R: clamp(brow),
      browOuterUp_L: clamp(brow * 0.6 + askew), browOuterUp_R: clamp(brow * 0.6 - askew),
      browDown_L: clamp(frown - askew), browDown_R: clamp(frown + askew),
    };

    // postura: fica um tempo parada, muda devagar, e quase metade das vezes volta ao centro
    if (t >= nextPose) {
      nextPose = t + between(2.2, 6.5);
      const calm = random() < 0.45, size = listening ? 0.5 : speaking ? 1.2 : 1;
      pose = calm ? [0, 0, 0] : [around(0.028) * size, around(0.06) * size, around(0.032) * size];
    }
    if (t >= nextShoulder) {
      nextShoulder = t + between(3.5, 9);
      shoulder = random() < 0.4 ? [0, 0, 0] : [around(1), around(1), around(1)];
    }
    const lean = listening ? [0.035, 0, 0.045] : thinking ? [-0.022, -0.035, -0.014] : alert ? [0.028, 0, 0] : [0, 0, 0];
    const m = still ? 0 : 1;
    const axis = (name: string, i: number, extra: number, drift: number) => m * (spring(name, lean[i]! + pose[i]! + extra, 5, dt) + drift);
    const head: [number, number, number] = [
      axis("hx", 0, -gy * 0.012, Math.sin(t * 0.53) * 0.004 + Math.sin(t * 1.27) * 0.002 + stress * 0.035),
      axis("hy", 1, gx * 0.05, Math.sin(t * 0.37) * 0.007 + Math.sin(t * 0.91) * 0.003),
      axis("hz", 2, 0, Math.sin(t * 0.29) * 0.004),
    ];
    return {
      face, head, gazeL, gazeR,
      shoulders: [m * spring("sl", shoulder[0]! + head[2] * 6, 3, dt), m * spring("sr", shoulder[1]! - head[2] * 6, 3, dt)],
      sway: m * spring("sway", shoulder[2]! + head[1] * 4, 2.5, dt),
      rings: clamp(spring("rings", alert ? 0.85 : executing ? 0.9 : listening ? 0.68 : thinking ? 0.6 : speaking ? 0.5 : 0.34, 14, dt) + volume * 0.22),
      orbit: still ? 0 : spring("orbit", thinking ? 2.3 : executing ? 3 : speaking ? 1.25 : alert ? 1.6 : 0.7, 6, dt),
      pulse: still ? 0 : clamp(spring("pulse", thinking ? 1 : executing ? 0.55 : 0, 10, dt)),
      voice: volume,
      light: spring("light", thinking ? 0.22 : executing ? 0.3 : listening ? 0.14 : alert ? 0.28 : 0, 14, dt),
      breath: m * (Math.sin(t * 1.45) * (0.85 + 0.15 * Math.sin(t * 0.23))),
    };
  };
}

/** Recorte da cena (unidades do modelo): tela pequena aproxima o rosto; as demais mostram os aros inteiros. */
export function framing(width: number, height: number) {
  const aspect = width / height;
  if (Math.min(width, height) < 170) return { cy: 0.4, h: Math.max(10.5, 8 / aspect) };
  // palco baixo e quase quadrado (celular): os controles cobrem a parte de baixo, então o rosto sobe
  if (height < 440 && aspect < 1.3) return { cy: -2.4, h: Math.max(18, 12.6 / aspect) };
  return { cy: -0.2, h: Math.max(15.5, 12.6 / aspect) };
}
