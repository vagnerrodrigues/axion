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

const MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
/** Siglas e formatos que a voz em português lê errado. Só o que não tem duplo sentido. */
const PT: [RegExp, string | ((...m: string[]) => string)][] = [
  [/\bSAP\s*B1\b/g, "sap bê um"],
  [/\bB1\b/g, "bê um"],
  [/\bNFS-?e\b/gi, "nota fiscal de serviço"],
  [/\bNF-?e\b/gi, "nota fiscal eletrônica"],
  [/\bSLAs\b/g, "esse ele ás"],
  [/\bSLA\b/g, "esse ele á"],
  [/\bTI\b/g, "tê i"],
  [/R\$\s?(\d[\d.]*)(?:,(\d{2}))?/g, (_, whole, cents) => `${whole} ${whole === "1" ? "real" : "reais"}${cents && cents !== "00" ? ` e ${Number(cents)} centavos` : ""}`],
  [/\b([01]?\d|2[0-3])(?:h|:)([0-5]\d)\b/g, (_, h, m) => `${Number(h)} horas${m === "00" ? "" : ` e ${Number(m)}`}`],
  [/\b(0?[1-9]|[12]\d|3[01])\/(0[1-9]|1[0-2])(?:\/(\d{4}))?\b/g, (_, d, m, y) => `${Number(d)} de ${MONTHS[Number(m) - 1]}${y ? ` de ${y}` : ""}`],
  [/\bn[º°]\s*/gi, "número "],
  [/\bex\.:?\s/gi, "por exemplo, "],
];

/**
 * Prepara o texto para soar falado: pronúncia (pt-BR), pausa no fim de cada linha e um pedaço por frase,
 * para a fala começar sem esperar a resposta inteira. Recebe a saída de `speakable`.
 */
export function sentences(plain: string, locale = "pt-BR", max = 200) {
  let text = plain;
  if (locale.startsWith("pt")) for (const [re, to] of PT) text = text.replace(re, to as string);
  const parts = text.split("\n").map((l) => l.trim()).filter(Boolean)
    .map((l) => (/[.!?:;,…]$/.test(l) ? l : `${l}.`))
    .flatMap((l) => l.split(/(?<=[.!?…])\s+/));
  // o primeiro pedaço sai curto para começar logo; os seguintes juntam frases curtas, com melhor entonação
  const out: string[] = [];
  for (const part of parts) {
    const last = out.length - 1;
    if (last > 0 && out[last].length + part.length < max) out[last] += ` ${part}`;
    else out.push(part);
  }
  return out;
}
