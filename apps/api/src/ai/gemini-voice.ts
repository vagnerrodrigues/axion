/**
 * Voz pelo Gemini (ADR-035): opção manual, desligada por padrão (AI_TTS_GEMINI=on). O texto da resposta sai para o Google; o áudio do
 * microfone não. A chave só vai no cabeçalho e nunca aparece em log.
 *
 * A cota grátis é pequena e vale por modelo: usamos uma lista em ordem, cada um com sua própria pausa, e
 * guardamos o áudio das frases repetidas para não gastar pedido à toa.
 */
import { createHash } from "node:crypto";

const BASE = "https://generativelanguage.googleapis.com";
const DEFAULT_MODELS = "gemini-3.8-flash-lite-tts,gemini-3.8-flash-tts,gemini-3.1-flash-tts-preview,gemini-2.5-flash-preview-tts";
/** Limite por minuto passa logo; o do dia só renova mais tarde; chave recusada ou modelo inexistente não mudam sozinhos. */
const PAUSE = { minute: 65_000, day: 60 * 60_000, refused: 10 * 60_000 } as const;
/** Quem espera é a pessoa: passou disso, a frase fica só no texto. Vale para a lista inteira, não por modelo. */
const DEADLINE_MS = 7_000;
const CACHE_BYTES = 24 * 1024 * 1024;
/** O modelo adivinha o idioma pelo texto; em frase curta com nome próprio ele erra, então dizemos. */
const LANGUAGE = { "pt-BR": "speaking Brazilian Portuguese, with every English word or company name (for example Prime One) pronounced in natural native English", en: "in English", es: "in Spanish" } as const;

const pausedUntil = new Map<string, number>();
/** 429 seguidos no mesmo modelo: a cota não voltou, então a pausa dobra até a do limite diário. */
const busy = new Map<string, number>();
const cache = new Map<string, Buffer>();
let cached = 0;

export const geminiVoiceOn = () => process.env.AI_TTS_GEMINI === "on" && !!process.env.GEMINI_API_KEY;
const models = () => (process.env.AI_TTS_GEMINI_MODEL || DEFAULT_MODELS).split(",").map((m) => m.trim()).filter(Boolean);
/** Há algum modelo que valha a pena tentar agora? */
export const geminiReady = () => geminiVoiceOn() && models().some((m) => Date.now() >= (pausedUntil.get(m) ?? 0));

/** Os modelos anteriores ao 3.8 devolvem o som cru (PCM 16 bits, mono): o navegador precisa do cabeçalho WAV. */
function wav(pcm: Buffer, rate: number) {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

async function ask(model: string, text: string, locale: keyof typeof LANGUAGE, voice: string, budget: number): Promise<Buffer> {
  // Só os modelos 3.8 aceitam o estilo à parte; nos anteriores ele viraria texto falado.
  const style = model.startsWith("gemini-3.8") ? { speech_metadata: { style: `${process.env.AI_TTS_GEMINI_STYLE || "natural, warm and conversational"}, ${LANGUAGE[locale]}` } } : {};
  const res = await fetch(`${process.env.GEMINI_API_URL || BASE}/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY! },
    signal: AbortSignal.timeout(budget),
    body: JSON.stringify({
      // <...> no texto seria lido como marcação de efeito sonoro
      contents: [{ role: "user", parts: [{ text: text.replace(/[<>]/g, " "), ...style }] }],
      generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { voice } } },
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    const times = res.status === 429 ? (busy.get(model) ?? 0) + 1 : 0;
    busy.set(model, times);
    const pause = res.status === 429 ? (/PerDay/i.test(detail) ? PAUSE.day : Math.min(PAUSE.day, PAUSE.minute * 2 ** (times - 1))) : [400, 401, 403, 404].includes(res.status) ? PAUSE.refused : 0;
    if (pause) pausedUntil.set(model, Date.now() + pause);
    throw new Error(`${model} HTTP ${res.status}`);
  }
  busy.delete(model);
  const data = (await res.json()) as { candidates?: { content?: { parts?: { inlineData?: { data?: string; mimeType?: string } }[] } }[] };
  const part = data.candidates?.[0]?.content?.parts?.[0]?.inlineData;
  if (!part?.data) throw new Error(`${model} sem áudio`);
  const audio = Buffer.from(part.data, "base64");
  const raw = /^audio\/(l16|pcm)/i.test(part.mimeType ?? "");
  return raw ? wav(audio, Number(/rate=(\d+)/.exec(part.mimeType!)?.[1]) || 24_000) : audio;
}

/** WAV da frase, e de qual modelo veio (null = guardado). Lança com os motivos, sem a chave. */
export async function geminiSpeak(text: string, locale: keyof typeof LANGUAGE = "pt-BR", owner = ""): Promise<{ audio: Buffer; model: string | null }> {
  const voice = process.env.AI_TTS_GEMINI_VOICE || "Kore";
  const key = createHash("sha256").update(JSON.stringify([owner, voice, locale, text])).digest("base64");
  const hit = cache.get(key);
  if (hit) { cache.delete(key); cache.set(key, hit); return { audio: hit, model: null }; }
  const failures: string[] = [];
  const deadline = Date.now() + DEADLINE_MS;
  for (const model of models()) {
    if (Date.now() < (pausedUntil.get(model) ?? 0)) continue;
    const budget = deadline - Date.now();
    if (budget < 500) break;
    try {
      const audio = await ask(model, text, locale, voice, budget);
      cache.set(key, audio);
      cached += audio.length;
      for (const [old, value] of cache) { if (cached <= CACHE_BYTES) break; cache.delete(old); cached -= value.length; }
      return { audio, model };
    } catch (e) {
      // modelo que não respondeu a tempo não faz a próxima frase esperar de novo
      if (e instanceof DOMException && e.name === "TimeoutError") pausedUntil.set(model, Date.now() + PAUSE.minute);
      failures.push(e instanceof Error ? e.message : String(e));
    }
  }
  throw new Error(failures.join("; ") || "modelos em pausa");
}
