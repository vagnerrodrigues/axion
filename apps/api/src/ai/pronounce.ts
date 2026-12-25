export interface Pronunciation { from: string; to: string }

/** Para a voz local em português, que lê inglês como se escreve. A organização pode trocar cadastrando o mesmo termo. */
export const LOCAL_DEFAULTS: Pronunciation[] = [{ from: "Prime One", to: "Práime Uan" }];

/** Troca, só no que vai ser falado, palavras inteiras pela grafia que a voz lê certo. Termos longos primeiro. */
export function pronounce(text: string, own: readonly Pronunciation[], defaults: readonly Pronunciation[] = []) {
  const all = new Map(defaults.concat(own).map((p) => [p.from.toLocaleLowerCase(), p.to]));
  if (!all.size) return text;
  const terms = [...all.keys()].sort((a, b) => b.length - a.length).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${terms.join("|")})(?![\\p{L}\\p{N}])`, "giu");
  return text.replace(re, (m) => all.get(m.toLocaleLowerCase()) ?? m);
}
