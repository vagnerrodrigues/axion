import { api, ApiError } from "@/lib/desk/api";
import { API_INIT, API_URL } from "@/lib/auth/adapter";
import type { Audience } from "./api";
import { pickVoice, sentences, speakable } from "./voice-text";
import { VOICE_LEVEL, vadStart, vadStep, type MicMode } from "./vad";

export interface VoiceStatus { listen: boolean; speak: boolean }
const BASE = { staff: "ai/voice", portal: "portal/voice" } as const satisfies Record<Audience, string>;
export const voiceStatus = (audience: Audience) => api.get<VoiceStatus>(`${BASE[audience]}/status`);

/** O navegador só entrega o microfone em HTTPS (ou localhost). */
export const micSupported = () => typeof window !== "undefined" && window.isSecureContext && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined";

export interface Recording {
  /** Volume atual, de 0 a 1. */
  level(): number;
  stop(): void;
  cancel(): void;
  /** O áudio, ou null se nada foi dito ou se foi cancelado. */
  result: Promise<Blob | null>;
}

const SILENCE_MS = 1400, GIVE_UP_MS = 7000, MAX_MS = 60_000, STEP_MS = 50;

function meter(context: AudioContext, source: AudioNode) {
  const analyser = context.createAnalyser();
  analyser.fftSize = 512;
  source.connect(analyser);
  const data = new Uint8Array(analyser.fftSize);
  const level = () => {
    analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (const v of data) sum += ((v - 128) / 128) ** 2;
    return Math.min(1, Math.sqrt(sum / data.length) * 4);
  };
  return { analyser, level };
}

/** Grava até a pessoa parar de falar (ou clicar de novo). Rejeita se o microfone for negado. */
export async function record(): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  const context = new AudioContext();
  await context.resume();
  const { level } = meter(context, context.createMediaStreamSource(stream));
  const recorder = new MediaRecorder(stream);
  const chunks: Blob[] = [];
  let heard = false, quietSince = 0, cancelled = false;
  const started = performance.now();
  const stop = () => { if (recorder.state !== "inactive") recorder.stop(); };
  const timer = setInterval(() => {
    const now = performance.now();
    if (level() > VOICE_LEVEL) { heard = true; quietSince = 0; }
    else quietSince ||= now;
    if ((heard && quietSince && now - quietSince > SILENCE_MS) || (!heard && now - started > GIVE_UP_MS) || now - started > MAX_MS) stop();
  }, 100);
  const result = new Promise<Blob | null>((resolve) => {
    recorder.ondataavailable = (e) => chunks.push(e.data);
    recorder.onstop = () => {
      clearInterval(timer);
      stream.getTracks().forEach((t) => t.stop()); // apaga a luz do microfone
      void context.close();
      resolve(!cancelled && heard ? new Blob(chunks, { type: recorder.mimeType || "audio/webm" }) : null);
    };
  });
  recorder.start();
  return { level, stop, cancel: () => { cancelled = true; stop(); }, result };
}

export interface OpenMic {
  level(): number;
  setMode(mode: MicMode): void;
  close(): void;
}

/**
 * Microfone aberto: grava frase a frase sem clique. Depois de entregar uma frase fica em pausa até o
 * `setMode` seguinte. No modo "speaking" continua gravando, para a pessoa poder interromper falando.
 */
export async function openMic(on: { phrase(audio: Blob): void; voice(active: boolean): void; interrupt(): void }): Promise<OpenMic> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  const context = new AudioContext();
  // Sem gesto da pessoa o navegador segura o áudio: retoma no primeiro toque.
  const wake = () => void context.resume();
  wake();
  addEventListener("pointerdown", wake);
  addEventListener("keydown", wake);
  const { level } = meter(context, context.createMediaStreamSource(stream));
  let mode: MicMode = "paused", vad = vadStart(), recorder: MediaRecorder | null = null, active = false, closed = false;
  const voiced = (v: boolean) => { if (v !== active) { active = v; on.voice(v); } };
  const drop = () => {
    if (!recorder) return;
    recorder.ondataavailable = recorder.onstop = null;
    if (recorder.state !== "inactive") recorder.stop();
    recorder = null;
  };
  const start = () => {
    drop();
    vad = vadStart();
    const r = new MediaRecorder(stream), chunks: Blob[] = [];
    r.ondataavailable = (e) => chunks.push(e.data);
    r.onstop = () => on.phrase(new Blob(chunks, { type: r.mimeType || "audio/webm" }));
    r.start();
    recorder = r;
  };
  const timer = setInterval(() => {
    if (closed || mode === "paused" || context.state !== "running") return;
    const now = level();
    const { state, action } = vadStep(vad, now, STEP_MS, mode);
    vad = state;
    if (mode === "listen") voiced(state.voicedMs > 100 && now > VOICE_LEVEL ? true : state.voicedMs > 0 && active);
    if (action === "emit") {
      mode = "paused";
      voiced(false);
      const r = recorder;
      recorder = null;
      r?.stop();
    } else if (action === "discard") { voiced(false); start(); }
    else if (action === "interrupt") {
      // a gravação já tem o começo da frase: continua nela
      mode = "listen";
      vad = { ...vad, quietMs: 0 };
      on.interrupt();
    }
  }, STEP_MS);
  return {
    level,
    setMode: (next) => {
      if (closed || next === mode) return;
      // interrompeu agora há pouco: a frase em curso não recomeça
      const keep = next === "listen" && mode === "listen";
      mode = next;
      if (next === "paused") { drop(); voiced(false); } else if (!keep) start();
    },
    close: () => {
      closed = true;
      clearInterval(timer);
      removeEventListener("pointerdown", wake);
      removeEventListener("keydown", wake);
      drop();
      voiced(false);
      stream.getTracks().forEach((t) => t.stop());
      void context.close();
    },
  };
}

export async function transcribe(audience: Audience, audio: Blob, locale: string): Promise<string> {
  const res = await fetch(`${API_URL}/v1/${BASE[audience]}/transcribe`, {
    ...API_INIT, method: "POST", body: audio,
    headers: { ...API_INIT.headers, "Content-Type": "application/octet-stream", "x-file-type": audio.type, "x-locale": locale },
  });
  const data = (await res.json().catch(() => ({}))) as { text?: string; code?: string };
  if (!res.ok) throw new ApiError(res.status, data.code ?? "error", data);
  return data.text ?? "";
}

export interface Speech { level(): number; stop(): void; done: Promise<void> }

/** Lê a resposta em voz alta: voz do servidor quando ligada, senão uma voz feminina do próprio aparelho. */
export function speak(audience: Audience, text: string, locale: string, server: boolean): Speech {
  const parts = sentences(speakable(text, undefined, locale), locale);
  const abort = new AbortController();
  let level = () => 0;
  let halt = () => {};
  const done = (async () => {
    let next = 0;
    if (server && parts.length) {
      const context = new AudioContext();
      const load = async (say: string) => {
        const res = await fetch(`${API_URL}/v1/${BASE[audience]}/speak`, { ...API_INIT, method: "POST", body: JSON.stringify({ text: say, locale }), signal: abort.signal });
        if (!res.ok) throw new Error("speak");
        return context.decodeAudioData(await res.arrayBuffer());
      };
      try {
        // busca a frase seguinte enquanto a atual toca, para não ficar buraco entre elas
        let coming = load(parts[0]);
        while (next < parts.length) {
          const buffer = await coming;
          if (next + 1 < parts.length) { coming = load(parts[next + 1]); coming.catch(() => {}); }
          if (abort.signal.aborted) return;
          const source = context.createBufferSource();
          source.buffer = buffer;
          const m = meter(context, source);
          m.analyser.connect(context.destination);
          level = m.level;
          await context.resume();
          await new Promise<void>((resolve) => {
            source.onended = () => resolve();
            halt = () => { source.stop(); resolve(); };
            source.start();
          });
          if (abort.signal.aborted) return;
          next++;
        }
        return;
      } catch { /* servidor sem voz ou áudio inválido: o que falta sai na voz do aparelho */ } finally { void context.close(); }
    }
    const say = parts.slice(next).join(" ");
    const synth = window.speechSynthesis;
    const voice = synth && pickVoice(synth.getVoices(), locale);
    if (!say || !voice || abort.signal.aborted) return;
    await new Promise<void>((resolve) => {
      const u = new SpeechSynthesisUtterance(say);
      u.voice = voice; u.lang = voice.lang;
      u.onend = u.onerror = () => resolve();
      level = () => Math.abs(Math.sin(performance.now() / 130) * Math.sin(performance.now() / 340));
      halt = () => { synth.cancel(); resolve(); };
      synth.speak(u);
    });
  })().finally(() => { level = () => 0; });
  return { level: () => level(), stop: () => { abort.abort(); halt(); }, done };
}
