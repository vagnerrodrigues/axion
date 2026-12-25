/** Texto da resposta do jeito que se fala: sem marcação, sem links e sem códigos internos. */
export function speakable(text: string, max = 1500) {
  const plain = text
    .replace(/\[\[[^\]]*\]\]/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/^\s*(?:[-*•]|\d+[.)])\s+/gm, "")
    .replace(/^\s*(?:#{1,6}|>)\s+/gm, "")
    .replace(/[*_`]/g, "")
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
