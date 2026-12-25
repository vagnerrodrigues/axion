/**
 * Máquina de estados da personagem, sem desenho nenhum: a cada quadro devolve o que o rosto, a cabeça e os
 * aros devem fazer. Quem renderiza (engine.ts) só aplica.
 */
export type CharacterState = "idle" | "listening" | "thinking" | "speaking" | "alert";

export interface Pose {
  /** Pesos dos morph targets do modelo (nomes ARKit). */
  face: Record<string, number>;
  /** Rotação da cabeça em radianos: inclinação para baixo, giro, tombo. */
  head: [number, number, number];
  /** Olhar, de -1 a 1 (x para a direita da tela, y para cima). */
  gaze: [number, number];
  /** Energia dos aros (0 a 1), velocidade da órbita e azul da pele. */
  rings: number; orbit: number; light: number; breath: number;
}
export interface Input { state: CharacterState; time: number; dt: number; level: number; pointer: [number, number] | null; still?: boolean }

const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));

export function createBehavior(random: () => number = Math.random) {
  let nextBlink = 1.5, blinkAt = -9, nextLook = 1, look: [number, number] = [0, 0];
  const now: Record<string, number> = {};
  const to = (name: string, target: number, rate: number, dt: number) => (now[name] = (now[name] ?? target) + (target - (now[name] ?? target)) * Math.min(1, dt * rate));

  return ({ state, time: t, dt, level, pointer, still }: Input): Pose => {
    // piscadas em intervalos irregulares, às vezes em par
    if (t >= nextBlink) { blinkAt = t; nextBlink = t + (random() < 0.15 ? 0.35 : 2.2 + random() * 3.8); }
    const b = (t - blinkAt) / 0.18, blink = !still && b >= 0 && b < 1 ? Math.sin(Math.PI * b) : 0;
    if (t >= nextLook) { nextLook = t + 0.9 + random() * 2.4; look = random() < 0.65 ? [0, 0] : [(random() - 0.5) * 0.7, (random() - 0.5) * 0.3]; }

    const thinking = state === "thinking", speaking = state === "speaking", listening = state === "listening", alert = state === "alert";
    const want: [number, number] = thinking ? [-0.55, 0.5] : listening || alert ? [0, 0] : pointer ? [pointer[0] * 0.6, pointer[1] * 0.4] : look;
    const gx = to("gx", still ? 0 : want[0], 14, dt), gy = to("gy", still ? 0 : want[1], 14, dt);

    // boca pelo volume da voz (não é sincronia fonética: não há visemas no serviço de voz)
    const voice = speaking && !still ? clamp((level - 0.03) * 2.1) ** 0.8 : 0;
    const open = to("mouth", voice, voice > (now.mouth ?? 0) ? 26 : 14, dt);
    const shape = 0.5 + 0.5 * Math.sin(t * 5.3) * Math.sin(t * 2.1);

    const lids = blink;
    const brow = to("brow", alert ? 0.5 : listening ? 0.3 : speaking ? 0.12 * open : 0, 5, dt);
    const frown = to("frown", thinking ? 0.35 : 0, 4, dt);
    const smile = to("smile", speaking ? 0.12 : listening ? 0.1 : 0.04, 3, dt);
    const wide = to("wide", alert ? 0.4 : listening ? 0.15 : 0, 5, dt);
    const face: Record<string, number> = {
      eyeBlink_L: lids, eyeBlink_R: lids,
      eyeWide_L: wide * (1 - lids), eyeWide_R: wide * (1 - lids),
      eyeSquint_L: frown * 0.6, eyeSquint_R: frown * 0.6,
      eyeLookUp_L: clamp(gy), eyeLookUp_R: clamp(gy), eyeLookDown_L: clamp(-gy), eyeLookDown_R: clamp(-gy),
      eyeLookOut_L: clamp(gx), eyeLookIn_R: clamp(gx), eyeLookIn_L: clamp(-gx), eyeLookOut_R: clamp(-gx),
      jawOpen: open * 0.42, mouthFunnel: open * (1 - shape) * 0.35,
      mouthLowerDown_L: open * shape * 0.35, mouthLowerDown_R: open * shape * 0.35,
      mouthUpperUp_L: open * shape * 0.15, mouthUpperUp_R: open * shape * 0.15,
      mouthSmile_L: smile, mouthSmile_R: smile,
      browInnerUp_L: brow, browInnerUp_R: brow, browOuterUp_L: brow * 0.6, browOuterUp_R: brow * 0.6,
      browDown_L: frown, browDown_R: frown,
    };
    const m = still ? 0 : 1;
    const head: [number, number, number] = [
      to("hx", listening ? 0.035 : thinking ? -0.02 : 0, 2.5, dt) + m * (Math.sin(t * 0.53) * 0.008 + open * 0.015 - gy * 0.01),
      to("hy", thinking ? -0.05 : 0, 2.5, dt) + m * (Math.sin(t * 0.37) * 0.022 + gx * 0.03 + (speaking ? Math.sin(t * 1.9) * 0.012 : 0)),
      to("hz", listening ? 0.045 : 0, 2.5, dt) + m * Math.sin(t * 0.29) * 0.006,
    ];
    return {
      face, head, gaze: [gx, gy],
      rings: clamp(to("rings", listening ? 0.75 : thinking ? 0.65 + 0.25 * Math.sin(t * 4) : speaking ? 0.55 + open * 0.45 : alert ? 0.9 : 0.35, 6, dt)),
      orbit: to("orbit", still ? 0 : thinking ? 2.6 : speaking ? 1.3 : 0.7, 2, dt),
      light: to("light", thinking ? 0.25 : listening ? 0.15 : alert ? 0.3 : 0, 3, dt),
      breath: m * Math.sin(t * 1.45),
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
