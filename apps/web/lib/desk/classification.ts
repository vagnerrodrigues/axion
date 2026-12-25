/** Categoria › Serviço › Item › Subitem › Detalhe: uma árvore só, de até cinco níveis (ADR-033). */
export const LEVELS = ["category", "service", "item", "subitem", "detail"] as const;
export interface TreeNode { id: string; parentId: string | null; name: string }

/** Da raiz até o nó. Vazio se o nó não está na lista. */
export function pathTo<T extends TreeNode>(rows: T[], id: string | null | undefined): T[] {
  const out: T[] = [];
  for (let n = rows.find((r) => r.id === id); n && !out.includes(n); ) { out.unshift(n); const up: string | null = n.parentId; n = rows.find((r) => r.id === up); }
  return out;
}
export const pathName = (rows: TreeNode[], id: string | null | undefined) => pathTo(rows, id).map((n) => n.name).join(" › ");

/** Em uso: a própria e todas acima dela ativas. */
export const inUse = <T extends TreeNode & { active: boolean }>(rows: T[]) => rows.filter((r) => pathTo(rows, r.id).every((n) => n.active));

/** Árvore achatada na ordem de leitura, com o nome completo: para listas de escolha única. */
export const flatOptions = (rows: TreeNode[]) => rows.map((r) => ({ id: r.id, name: pathName(rows, r.id) })).sort((a, b) => a.name.localeCompare(b.name));

/** Nomes digitados um por linha, sem vazios nem repetidos. */
export const linesOf = (text: string) => {
  const seen = new Set<string>();
  return text.split("\n").map((l) => l.trim()).filter((l) => l && !seen.has(l.toLowerCase()) && seen.add(l.toLowerCase()));
};

/** Sem acento, caixa nem hífen: "nfe" acha "NF-e". */
export const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f-]/g, "").toLowerCase();
export const wordsOf = (q: string) => q.split(/\s+/).map(fold).filter(Boolean);

/** Busca na árvore inteira: todas as palavras no caminho, e pelo menos uma no próprio nome (senão "invent" traria tudo abaixo). */
export function searchTree<T extends TreeNode>(rows: T[], q: string): T[][] {
  const words = wordsOf(q);
  if (!words.length) return [];
  return rows.map((r) => pathTo(rows, r.id)).filter((path) => {
    const all = fold(path.map((n) => n.name).join(" ")), own = fold(path.at(-1)!.name);
    return words.every((w) => all.includes(w)) && words.some((w) => own.includes(w));
  });
}

/** Trechos do texto, marcando os que casam com a busca (para destacar). */
export function highlight(text: string, words: string[]): { text: string; hit: boolean }[] {
  const chars = [...text];
  const flat = chars.flatMap((c, i) => [...fold(c)].map((f) => [f, i] as const));
  const joined = flat.map(([f]) => f).join("");
  const hits = new Set<number>();
  for (const w of words) {
    const at = joined.indexOf(w);
    if (at >= 0) for (let j = at; j < at + w.length; j++) hits.add(flat[j]![1]);
  }
  const out: { text: string; hit: boolean }[] = [];
  chars.forEach((c, i) => {
    const hit = hits.has(i), last = out.at(-1);
    if (last && last.hit === hit) last.text += c; else out.push({ text: c, hit });
  });
  return out;
}
