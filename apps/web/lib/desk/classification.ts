/** Categoria › Serviço › Item: uma árvore só, de até três níveis (ADR-033). */
export const LEVELS = ["category", "service", "item"] as const;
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
