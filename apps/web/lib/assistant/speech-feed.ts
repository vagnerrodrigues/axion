/**
 * Corta a resposta, à medida que chega, nos pontos onde já dá para falar: frase ou linha terminada.
 * O número de uma lista ("1. ") não conta como fim de frase, e bloco aberto (código, raciocínio) espera fechar.
 */
export function ready(text: string, from: number, early = false) {
  const rest = text.slice(from);
  let end = 0;
  for (const m of rest.matchAll(/[.!?…](?=\s)|\n/g)) {
    const cut = m.index + 1, piece = rest.slice(0, cut);
    if (/(^|\n)\s*\d+\.$/.test(piece)) continue;
    const open = (piece.match(/```/g)?.length ?? 0) % 2 || /<think>(?![\s\S]*<\/think>)/i.test(piece);
    if (!open) end = cut;
  }
  // para começar logo: sem frase terminada ainda, a primeira fala sai na primeira vírgula com algum corpo
  if (early && !end && !/```|<think>/i.test(rest)) end = comma(rest);
  return { piece: rest.slice(0, end), next: from + end };
}

/** Onde cortar na vírgula (ou ponto e vírgula, ou dois-pontos) depois de umas poucas palavras; 0 se não há. */
export function comma(text: string) {
  const m = /[,;:](?=\s)/g;
  m.lastIndex = 20;
  const found = m.exec(text);
  return found ? found.index + 1 : 0;
}

/** Primeira fala curta: frase comprida demora para ser sintetizada, então sai em duas. */
export function shortStart(parts: string[], max = 90) {
  const [first, ...rest] = parts;
  const at = first && first.length > max ? comma(first) : 0;
  return at ? [first!.slice(0, at), first!.slice(at).trim(), ...rest] : parts;
}
