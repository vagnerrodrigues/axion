/**
 * Voz pelo Gemini (ADR-035, opção do dono do servidor). O texto da resposta sai para o Google; o áudio do
 * microfone não. A chave só vai no cabeçalho e nunca aparece em log.
 */
const BASE = "https://generativelanguage.googleapis.com";
/** Cota estourada ou chave recusada: passa um tempo sem tentar, e a voz local atende. */
const COOLDOWN_MS = 10 * 60_000;
const TIMEOUT_MS = 20_000;
let pausedUntil = 0;
/** O modelo adivinha o idioma pelo texto; em frase curta com nome próprio ele erra, então dizemos. */
const LANGUAGE = { "pt-BR": "speaking Brazilian Portuguese, with every English word or company name (for example Prime One) pronounced in natural native English", en: "in English", es: "in Spanish" } as const;

export const geminiVoiceOn = () => process.env.AI_TTS_PROVIDER === "gemini" && !!process.env.GEMINI_API_KEY;

/** WAV da frase. Lança com o motivo, sem a chave, se o Google não atender. */
export async function geminiSpeak(text: string, locale: keyof typeof LANGUAGE = "pt-BR"): Promise<Buffer> {
  if (Date.now() < pausedUntil) throw new Error("gemini em pausa");
  const model = process.env.AI_TTS_GEMINI_MODEL || "gemini-3.8-flash-lite-tts";
  const res = await fetch(`${process.env.GEMINI_API_URL || BASE}/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY! },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    body: JSON.stringify({
      // <...> no texto seria lido como marcação de efeito sonoro
      contents: [{ role: "user", parts: [{ text: text.replace(/[<>]/g, " "), speech_metadata: { style: `${process.env.AI_TTS_GEMINI_STYLE || "natural, warm and conversational"}, ${LANGUAGE[locale]}` } }] }],
      generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { voice: process.env.AI_TTS_GEMINI_VOICE || "Kore" } } },
    }),
  });
  if (!res.ok) {
    await res.body?.cancel();
    if ([401, 403, 429].includes(res.status)) pausedUntil = Date.now() + COOLDOWN_MS;
    throw new Error(`gemini HTTP ${res.status}`);
  }
  const data = (await res.json()) as { candidates?: { content?: { parts?: { inlineData?: { data?: string } }[] } }[] };
  const audio = data.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
  if (!audio) throw new Error("gemini sem áudio");
  return Buffer.from(audio, "base64");
}
