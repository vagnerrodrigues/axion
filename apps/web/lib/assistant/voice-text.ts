const NUMBER = { pt: "número ", en: "number ", es: "número " } as const;

/** Texto da resposta do jeito que se fala: sem raciocínio, emojis, marcação, links nem símbolos soltos. */
export function speakable(text: string, max = 1500, locale = "pt-BR") {
  const number = NUMBER[locale.slice(0, 2) as keyof typeof NUMBER] ?? NUMBER.pt;
  const plain = text
    .replace(/<think>[\s\S]*?(<\/think>|$)/gi, "")
    .replace(/```[\s\S]*?(```|$)/g, "")
    // emojis e o que os compõe (tom de pele, bandeiras, junções) seriam lidos pelo nome
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u200d\ufe0f\u20e3]/gu, "")
    .replace(/(^|\s)[:;]-?[()DPp](?=\s|$)/g, "$1")
    .replace(/\[\[[^\]]*\]\]/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/^\s*(?:[-*•]|\d+[.)])\s+/gm, "")
    .replace(/^\s*(?:#{1,6}|>)\s+/gm, "")
    .replace(/#(?=\d)/g, number)
    .replace(/\s*(?:->|=>|[→⇒])\s*/g, ", ")
    .replace(/[*_`~^|\\•·■□●◦▪]/g, " ")
    .replace(/ +([.,;:!?])/g, "$1")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n+\s*/g, "\n")
    .trim();
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max);
  return cut.slice(0, Math.max(cut.lastIndexOf(". ") + 1, cut.lastIndexOf("\n"), 0) || max);
}

export interface BrowserVoice { name: string; lang: string; localService: boolean }
const FEMALE = /maria|francisca|luciana|fernanda|vit[oó]ria|helena|sabina|paulina|m[oó]nica|zira|samantha|aria|jenny|female|feminin/i;

/**
 * Voz do próprio aparelho, para quando o servidor não tem voz. Só vozes locais: as remotas do navegador
 * mandariam o texto da resposta para fora. Sem voz feminina local no idioma, não fala.
 */
export function pickVoice<T extends BrowserVoice>(voices: readonly T[], locale: string): T | null {
  const lang = locale.slice(0, 2).toLowerCase();
  const mine = voices.filter((v) => v.localService && v.lang.toLowerCase().startsWith(lang) && FEMALE.test(v.name));
  return mine.find((v) => v.lang.toLowerCase() === locale.toLowerCase()) ?? mine[0] ?? null;
}

const words = (s: string) => s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").match(/[\p{L}\p{N}]+/gu) ?? [];
/** Frases que o reconhecimento inventa a partir de ruído, sem ninguém ter falado. */
const PHANTOM = /amara\.org|legendas? (pela|por|da)|subt[ií]tulos? (por|de la)|obrigad[oa] por assistir|thanks for watching|inscreva-se/i;

/** Com o microfone aberto, o que não deve virar mensagem: vazio, só pontuação ou frase fantasma. */
export const isNoise = (heard: string) => !words(heard).length || PHANTOM.test(heard);

/** A própria voz dela voltando pelo microfone: quase todas as palavras já estavam no que acabou de ser dito. */
export function isEcho(heard: string, said: string) {
  const mine = words(heard);
  if (mine.length < 4) return false; // respostas curtas ("sim, pode abrir") sempre passam
  const spoken = ` ${words(said).join(" ")} `;
  let pairs = 0;
  for (let i = 1; i < mine.length; i++) if (spoken.includes(` ${mine[i - 1]} ${mine[i]} `)) pairs++;
  return pairs / (mine.length - 1) >= 0.7;
}
