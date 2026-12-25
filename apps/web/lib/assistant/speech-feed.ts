/**
 * Corta a resposta, à medida que chega, nos pontos onde já dá para falar: frase ou linha terminada.
 * O número de uma lista ("1. ") não conta como fim de frase, e bloco aberto (código, raciocínio) espera fechar.
 */
export function ready(text: string, from: number) {
  const rest = text.slice(from);
  let end = 0;
  for (const m of rest.matchAll(/[.!?…](?=\s)|\n/g)) {
    const cut = m.index + 1, piece = rest.slice(0, cut);
    if (/(^|\n)\s*\d+\.$/.test(piece)) continue;
    const open = (piece.match(/```/g)?.length ?? 0) % 2 || /<think>(?![\s\S]*<\/think>)/i.test(piece);
    if (!open) end = cut;
  }
  return { piece: rest.slice(0, end), next: from + end };
}
