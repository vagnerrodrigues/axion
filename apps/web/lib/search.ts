/** Mesmas regras da API (apps/api/src/common/search.ts): sem acento, sem maiúscula, "#3" = "3". O tamanho do texto não muda. */
export const fold = (s: string) => Array.from(s, (c) => { const r = c.normalize("NFD")[0]!.toLowerCase(); return r.length === c.length ? r : c; }).join("");
export const searchWords = (q: string) => fold(q).split(/\s+/).map((w) => w.replace(/^#+/, "")).filter(Boolean).slice(0, 8);
export const matchesAll = (q: string, ...texts: (string | null | undefined)[]) => {
  const hay = fold(texts.filter(Boolean).join(" "));
  return searchWords(q).every((w) => hay.includes(w));
};

/** Divide o texto em pedaços, marcando os que casaram com a busca. */
export function highlight(text: string, q: string): { text: string; hit: boolean }[] {
  const flat = fold(text);
  const on = new Array<boolean>(text.length).fill(false);
  for (const w of searchWords(q)) for (let i = flat.indexOf(w); i >= 0; i = flat.indexOf(w, i + w.length)) on.fill(true, i, i + w.length);
  const out: { text: string; hit: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const last = out.at(-1);
    if (last && last.hit === on[i]) last.text += text[i]; else out.push({ text: text[i]!, hit: on[i]! });
  }
  return out;
}
