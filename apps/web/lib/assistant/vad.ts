/**
 * Detecção de fala do microfone aberto: decide, a cada leitura de volume, se a frase terminou, se o trecho
 * gravado pode ser jogado fora ou se a pessoa começou a falar por cima da assistente.
 */
export type MicMode = "listen" | "speaking" | "paused";
export interface Vad { voicedMs: number; quietMs: number; idleMs: number }
export type VadAction = "none" | "emit" | "discard" | "interrupt";

export const VOICE_LEVEL = 0.06;
/** Por cima da voz dela o limiar é mais alto, para o eco que escapar do cancelamento não interromper. */
export const BARGE_LEVEL = 0.14;
const BARGE_MS = 350, MIN_SPEECH_MS = 250, END_MS = 1200, MAX_MS = 45_000, IDLE_MS = 8000, IDLE_SPEAKING_MS = 3000;

export const vadStart = (): Vad => ({ voicedMs: 0, quietMs: 0, idleMs: 0 });

export function vadStep(s: Vad, level: number, dt: number, mode: Exclude<MicMode, "paused">): { state: Vad; action: VadAction } {
  const idleMs = s.idleMs + dt;
  if (mode === "speaking") {
    const voicedMs = level > BARGE_LEVEL ? s.voicedMs + dt : 0;
    if (voicedMs >= BARGE_MS) return { state: { voicedMs, quietMs: 0, idleMs }, action: "interrupt" };
    if (!voicedMs && idleMs > IDLE_SPEAKING_MS) return { state: vadStart(), action: "discard" };
    return { state: { voicedMs, quietMs: 0, idleMs }, action: "none" };
  }
  const voiced = level > VOICE_LEVEL;
  const state = { voicedMs: s.voicedMs + (voiced ? dt : 0), quietMs: voiced ? 0 : s.quietMs + dt, idleMs };
  const heard = state.voicedMs >= MIN_SPEECH_MS;
  if (heard && (state.quietMs >= END_MS || idleMs >= MAX_MS)) return { state: vadStart(), action: "emit" };
  // estalo ou ruído curto: esquece e continua ouvindo
  if (!heard && (state.quietMs >= END_MS && state.voicedMs > 0 || idleMs > IDLE_MS)) return { state: vadStart(), action: "discard" };
  return { state, action: "none" };
}
