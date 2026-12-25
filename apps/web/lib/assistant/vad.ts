/**
 * Regras do microfone aberto em cima do detector de voz (Silero, que separa fala de ruído): quão fácil é
 * começar a ouvir, volume mínimo para descartar voz distante e quando a fala por cima interrompe a resposta.
 */
export type MicMode = "listen" | "speaking" | "paused";
export type Sensitivity = "low" | "normal" | "high";
export const SENSITIVITIES: readonly Sensitivity[] = ["low", "normal", "high"];

/** speech/silence: probabilidade de voz para começar e terminar; minMs: fala mínima; minLevel: volume (RMS). */
export const PROFILES = {
  low: { speech: 0.85, silence: 0.6, minMs: 450, minLevel: 0.03 },
  normal: { speech: 0.7, silence: 0.45, minMs: 300, minLevel: 0.012 },
  high: { speech: 0.5, silence: 0.35, minMs: 200, minLevel: 0.004 },
} as const;

export function rms(samples: Float32Array) {
  let sum = 0;
  for (const v of samples) sum += v * v;
  return samples.length ? Math.sqrt(sum / samples.length) : 0;
}

/** Trecho que o detector aceitou como fala mas é baixo demais (conversa ao fundo, TV) não vira mensagem. */
export const loudEnough = (audio: Float32Array, s: Sensitivity) => {
  // volume dos 30% de janelas mais fortes: as pausas da frase não puxam a média para baixo
  const size = 512, levels: number[] = [];
  for (let i = 0; i + size <= audio.length; i += size) levels.push(rms(audio.subarray(i, i + size)));
  levels.sort((a, b) => b - a);
  const top = levels.slice(0, Math.max(1, Math.round(levels.length * 0.3)));
  return !!levels.length && top.reduce((a, b) => a + b, 0) / top.length >= PROFILES[s].minLevel;
};

const BARGE_MS = 300;
/**
 * Por cima da voz dela a exigência é maior (voz certa e mais alta), para o eco que escapar do cancelamento
 * não interromper. Devolve há quanto tempo a pessoa está falando por cima.
 */
export function bargeIn(heldMs: number, probability: number, level: number, frameMs: number, s: Sensitivity) {
  const talking = probability >= Math.max(0.85, PROFILES[s].speech) && level >= PROFILES[s].minLevel * 2.5;
  const held = talking ? heldMs + frameMs : Math.max(0, heldMs - frameMs);
  return { held, interrupt: held >= BARGE_MS };
}

/** WAV mono 16 bits, o que o reconhecimento de fala recebe. */
export function wav(samples: Float32Array, rate = 16000) {
  const data = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (at: number, s: string) => { for (let i = 0; i < s.length; i++) data.setUint8(at + i, s.charCodeAt(i)); };
  text(0, "RIFF"); data.setUint32(4, 36 + samples.length * 2, true); text(8, "WAVEfmt ");
  data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, 1, true);
  data.setUint32(24, rate, true); data.setUint32(28, rate * 2, true); data.setUint16(32, 2, true); data.setUint16(34, 16, true);
  text(36, "data"); data.setUint32(40, samples.length * 2, true);
  samples.forEach((v, i) => data.setInt16(44 + i * 2, Math.max(-1, Math.min(1, v)) * 0x7fff, true));
  return data.buffer;
}
