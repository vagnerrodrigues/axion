import { api, ApiError } from "@/lib/desk/api";
import { API_INIT, API_URL } from "@/lib/auth/adapter";
import type { Audience } from "./api";
import { pickVoice, sentences, speakable } from "./voice-text";
import { bargeIn, loudEnough, PROFILES, rms, wav, type MicMode, type Sensitivity } from "./vad";
import { ready, shortStart } from "./speech-feed";
import type { AudioFrame } from "../livia/state";
import { spoken, timeline, type Viseme } from "../ai-assistant/visemes";

/** Para temas com boca: volume e formato estimado agora, pelo texto e pela posição no áudio. */
export interface Mouth { level: number; viseme: Viseme | null }

export interface VoiceStatus { listen: boolean; speak: boolean; /** Voz externa (Gemini) ligada: cada pedido gasta cota. */ premium?: boolean }
const BASE = { staff: "ai/voice", portal: "portal/voice" } as const satisfies Record<Audience, string>;
export const voiceStatus = (audience: Audience) => api.get<VoiceStatus>(`${BASE[audience]}/status`);

/** O navegador só entrega o microfone em HTTPS (ou localhost). */
export const micSupported = () => typeof window !== "undefined" && window.isSecureContext && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined";

export interface Recording {
  /** Volume e frequências do microfone agora. */
  audio(): AudioFrame;
  stop(): void;
  cancel(): void;
  /** O áudio, ou null se nada foi dito ou se foi cancelado. */
  result: Promise<Blob | null>;
}

const SILENCE_MS = 1400, GIVE_UP_MS = 7000, MAX_MS = 60_000, VOICE_LEVEL = 0.06;

function meter(context: AudioContext, source: AudioNode) {
  const analyser = context.createAnalyser();
  analyser.fftSize = 512;
  analyser.smoothingTimeConstant = 0.6;
  source.connect(analyser);
  const data = new Uint8Array(analyser.fftSize);
  const level = () => {
    analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (const v of data) sum += ((v - 128) / 128) ** 2;
    return Math.min(1, Math.sqrt(sum / data.length) * 4);
  };
  const bins = new Uint8Array(analyser.frequencyBinCount), perBin = context.sampleRate / analyser.fftSize;
  const band = (from: number, to: number) => {
    const a = Math.max(1, Math.floor(from / perBin)), b = Math.min(bins.length, Math.ceil(to / perBin));
    let sum = 0;
    for (let i = a; i < b; i++) sum += bins[i]!;
    return sum / Math.max(1, b - a) / 255;
  };
  const audio = (): AudioFrame => {
    const volume = level();
    analyser.getByteFrequencyData(bins);
    return { level: volume, low: band(80, 400), mid: band(400, 2000), high: band(2000, 6000) };
  };
  return { analyser, level, audio };
}

/** Grava até a pessoa parar de falar (ou clicar de novo). Rejeita se o microfone for negado. */
export async function record(): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  const context = new AudioContext();
  await context.resume();
  const { level, audio } = meter(context, context.createMediaStreamSource(stream));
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
  return { audio, stop, cancel: () => { cancelled = true; stop(); }, result };
}

export interface OpenMic {
  audio(): AudioFrame;
  setMode(mode: MicMode): void;
  close(): void;
}

interface MicVad { start(): Promise<void>; destroy(): Promise<void> }
interface VadGlobal { MicVAD: { new: (options: Record<string, unknown>) => Promise<MicVad> } }
const scripts = new Map<string, Promise<void>>();
/** Arquivos servidos por nós (public/vad), carregados só quando alguém abre o microfone. */
const script = (src: string) => scripts.get(src) ?? scripts.set(src, new Promise<void>((resolve, reject) => {
  const el = document.createElement("script");
  el.src = src;
  el.onload = () => resolve();
  el.onerror = () => { scripts.delete(src); el.remove(); reject(new Error(src)); };
  document.head.append(el);
})).get(src)!;

/**
 * Microfone aberto: o detector de voz separa fala de ruído e entrega cada frase, sem clique. Depois de
 * entregar uma frase fica em pausa até o `setMode` seguinte. No modo "speaking" só a fala alta e contínua
 * conta, e interrompe a resposta.
 */
export async function openMic(sensitivity: Sensitivity, on: { phrase(audio: Blob): void; voice(active: boolean): void; interrupt(): void }): Promise<OpenMic> {
  // Pede o microfone antes de tudo, para a recusa chegar como recusa.
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
  const context = new AudioContext();
  // Sem gesto da pessoa o navegador segura o áudio: retoma no primeiro toque.
  const wake = () => void context.resume();
  wake();
  addEventListener("pointerdown", wake);
  addEventListener("keydown", wake);
  const release = () => {
    removeEventListener("pointerdown", wake);
    removeEventListener("keydown", wake);
    stream.getTracks().forEach((t) => t.stop());
    void context.close();
  };
  try {
    const { audio } = meter(context, context.createMediaStreamSource(stream));
    const base = "/vad/";
    await script(`${base}ort.wasm.min.js`);
    await script(`${base}bundle.min.js`);
    let mode: MicMode = "paused", held = 0, barged = false, closed = false;
    const profile = PROFILES[sensitivity];
    const detector = await (window as unknown as { vad: VadGlobal }).vad.MicVAD.new({
      model: "v5", baseAssetPath: base, onnxWASMBasePath: base,
      audioContext: context, startOnLoad: false,
      getStream: async () => stream, pauseStream: async () => {}, resumeStream: async () => stream,
      positiveSpeechThreshold: profile.speech, negativeSpeechThreshold: profile.silence,
      minSpeechMs: profile.minMs, redemptionMs: 900, preSpeechPadMs: 400,
      onSpeechStart: () => { if (mode === "listen") on.voice(true); },
      onVADMisfire: () => { on.voice(false); barged = false; },
      onFrameProcessed: (p: { isSpeech: number }, frame: Float32Array) => {
        if (mode !== "speaking") return;
        const next = bargeIn(held, p.isSpeech, rms(frame), frame.length / 16, sensitivity);
        held = next.held;
        if (!next.interrupt) return;
        held = 0; barged = true; mode = "listen";
        on.interrupt();
      },
      onSpeechEnd: (audio: Float32Array) => {
        on.voice(false);
        const mine = mode === "listen" || barged;
        barged = false;
        if (closed || !mine || !loudEnough(audio, sensitivity)) return;
        mode = "paused";
        on.phrase(new Blob([wav(audio)], { type: "audio/wav" }));
      },
    });
    await detector.start();
    return {
      audio,
      setMode: (next) => { if (!closed && next !== mode) { mode = next; held = 0; if (next !== "listen") on.voice(false); } },
      close: () => {
        closed = true;
        on.voice(false);
        void detector.destroy().catch(() => {}).then(release);
      },
    };
  } catch (e) {
    release();
    throw e;
  }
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

export interface Speech {
  /** Áudio da voz agora; null quando quem fala é a voz do aparelho, que não entrega o fluxo. */
  audio(): AudioFrame | null;
  /** Boca da fala em andamento (vale também para a voz do aparelho), ou null em silêncio. */
  mouth(): Mouth | null;
  stop(): void;
  done: Promise<void>;
  /** Recebe a resposta inteira até agora; fala o que já tem frase terminada. `last` fecha a resposta. */
  push(text: string, last?: boolean): void;
}

const MAX_SPOKEN = 1500;

/** Lê em voz alta enquanto o texto chega: voz do servidor quando ligada, senão uma voz feminina do próprio aparelho. */
export function speak(audience: Audience, locale: string, server: boolean, premium = false, onFallback: (local: boolean) => void = () => {}, batch = premium): Speech {
  const abort = new AbortController();
  const queue: string[] = [];
  const silence = { level: 0, low: 0, mid: 0, high: 0 };
  let current: () => AudioFrame | null = () => (own ? null : silence);
  let mouth: () => Mouth | null = () => null;
  const hush = () => { current = () => (own ? null : silence); mouth = () => null; };
  let halt = () => {};
  let wake = () => {};
  let from = 0, closed = false, total = 0, context: AudioContext | null = null, own = !server;
  // juntar texto só compensa enquanto a voz de cota está atendendo; na voz local, cada frase sai assim que fica pronta
  let batching = batch;
  // a frase seguinte é buscada enquanto a atual toca, para não ficar buraco entre elas
  let ahead = null as { say: string; audio: Promise<AudioBuffer> } | null, playing = false;

  const load = async (say: string) => {
    context ??= new AudioContext();
    const res = await fetch(`${API_URL}/v1/${BASE[audience]}/speak`, { ...API_INIT, method: "POST", body: JSON.stringify({ text: say, locale }), signal: abort.signal });
    if (!res.ok) throw new Error("speak");
    // a voz externa responde em WAV; vindo outro formato, quem falou foi a voz local
    if (premium) {
      const local = !res.headers.get("content-type")?.includes("wav");
      batching = !local;
      onFallback(local);
    }
    return context.decodeAudioData(await res.arrayBuffer());
  };
  const playServer = async (buffer: AudioBuffer, say: string) => {
    const shapes = timeline(say);
    const [from, to] = spoken(buffer.getChannelData(0), buffer.sampleRate);
    const source = context!.createBufferSource();
    source.buffer = buffer;
    const m = meter(context!, source);
    m.analyser.connect(context!.destination);
    current = m.audio;
    await context!.resume();
    await new Promise<void>((resolve) => {
      source.onended = () => resolve();
      halt = () => { source.stop(); resolve(); };
      source.start();
      const began = context!.currentTime;
      mouth = () => ({ level: m.level(), viseme: shapes.at((context!.currentTime - began - from) / Math.max(0.1, to - from)) });
    });
  };
  const playDevice = async (say: string) => {
    const synth = window.speechSynthesis;
    const voice = synth && pickVoice(synth.getVoices(), locale);
    if (!voice) return;
    await new Promise<void>((resolve) => {
      const u = new SpeechSynthesisUtterance(say);
      u.voice = voice; u.lang = voice.lang;
      u.onend = u.onerror = () => resolve();
      current = () => null; // sem fluxo de áudio: a tela não finge sincronia
      halt = () => { synth.cancel(); resolve(); };
      const shapes = timeline(say);
      let began = performance.now();
      u.onstart = () => { began = performance.now(); };
      // a voz do aparelho não informa volume nem duração: ritmo estimado, cerca de 14 letras por segundo
      mouth = () => ({ level: Math.abs(Math.sin(performance.now() / 130) * Math.sin(performance.now() / 340)), viseme: shapes.at(((performance.now() - began) / 1000) * 14 / Math.max(1, say.length)) });
      synth.speak(u);
    });
  };

  const prefetch = () => {
    if (own || ahead || !queue.length || abort.signal.aborted) return;
    const say = queue[0]!, audio = load(say);
    audio.catch(() => {});
    ahead = { say, audio };
  };

  const done = (async () => {
    while (!abort.signal.aborted) {
      const say = queue.shift();
      if (say === undefined) {
        if (closed) break;
        await new Promise<void>((resolve) => { wake = resolve; });
        continue;
      }
      if (!own) {
        try {
          const coming: Promise<AudioBuffer> = ahead?.say === say ? ahead.audio : load(say);
          ahead = null;
          const buffer = await coming;
          if (abort.signal.aborted) break;
          playing = true;
          prefetch();
          await playServer(buffer, say);
          playing = false;
          hush();
          continue;
        } catch { own = true; /* servidor sem voz ou áudio inválido: o que falta sai na voz do aparelho */ }
      }
      if (!abort.signal.aborted) await playDevice(say);
      hush();
    }
  })().finally(() => { hush(); void context?.close(); });

  return {
    audio: () => current(),
    mouth: () => mouth(),
    stop: () => { abort.abort(); halt(); wake(); },
    done,
    push: (text, last = false) => {
      if (closed) return;
      // com voz de cota, a primeira frase sai na hora e o resto vai junto: poucos pedidos por resposta
      if (batching && !last && from > 0 && text.length - from < 300) return;
      const { piece, next } = last ? { piece: text.slice(from), next: text.length } : ready(text, from, from === 0);
      // resposta que chegou de uma vez: um pedido só
      const whole = batching && last && from === 0, opening = from === 0;
      from = next;
      closed = last;
      const parts = sentences(speakable(piece, undefined, locale), locale, batching ? 400 : undefined);
      for (const say of whole && parts.length ? [parts.join(" ")] : opening && !batching ? shortStart(parts) : parts) {
        if (total >= MAX_SPOKEN) break;
        total += say.length;
        queue.push(say);
      }
      // já tocando: a próxima começa a ser sintetizada agora, não só quando esta terminar
      if (playing) prefetch();
      wake();
    },
  };
}

/** Toca um trecho com a voz do servidor, para conferir uma pronúncia. */
export async function previewVoice(text: string, locale: string) {
  const res = await fetch(`${API_URL}/v1/ai/voice/speak`, { ...API_INIT, method: "POST", body: JSON.stringify({ text: `${text}.`, locale }) });
  if (!res.ok) throw new Error("speak");
  const url = URL.createObjectURL(await res.blob());
  const audio = new Audio(url);
  audio.onended = () => URL.revokeObjectURL(url);
  await audio.play();
}
