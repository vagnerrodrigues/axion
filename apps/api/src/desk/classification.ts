import { BadRequestException } from "@nestjs/common";
import { and, asc, eq, sql, type SQLWrapper } from "drizzle-orm";
import { serviceCategories, tickets, ticketTypes, type Tx } from "@axion/db";

/** Categoria, serviço, item e o que vier abaixo (ADR-033). */
export const MAX_LEVELS = 5;

type Base = typeof ticketTypes.$inferSelect["baseType"];
type Node = { id: string; parentId: string | null };

/** Do nó até a raiz, começando por ele. Para num ciclo ou num pai que não está na lista. */
export function chain<T extends Node>(rows: T[], id: string | null | undefined): T[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out: T[] = [];
  for (let n = id ? byId.get(id) : undefined; n && !out.includes(n); n = n.parentId ? byId.get(n.parentId) : undefined) out.push(n);
  return out;
}

/** Nome completo de uma categoria, do mais geral ao mais específico: "SAP › Addons › Invent › BankPlus". */
export const categoryPathOf = (id: SQLWrapper) => sql<string | null>`(WITH RECURSIVE up AS (
    SELECT tenant_id, parent_id, name, 1 AS depth FROM service_categories WHERE id = ${id}
    UNION ALL
    SELECT p.tenant_id, p.parent_id, p.name, up.depth + 1 FROM service_categories p JOIN up ON p.tenant_id = up.tenant_id AND p.id = up.parent_id
    WHERE up.depth < ${sql.raw(String(MAX_LEVELS))})
  SELECT string_agg(name, ' › ' ORDER BY depth DESC) FROM up)`;

export const ticketCategoryPath = categoryPathOf(tickets.categoryId);

/** Categorias em uso: a própria e todas acima dela ativas. Desativar "SAP" tira de uso os serviços do SAP. */
export async function activeCategories(tx: Tx) {
  const rows = await tx.select({ id: serviceCategories.id, parentId: serviceCategories.parentId, name: serviceCategories.name, status: serviceCategories.status,
    defaultTeamId: serviceCategories.defaultTeamId }).from(serviceCategories).orderBy(asc(serviceCategories.sortOrder), asc(serviceCategories.name));
  return rows.filter((r) => chain(rows, r.id).every((n) => n.status === "active"));
}

/** O que o cliente escolhe ao abrir um chamado pelo portal. */
export async function portalOptions(tx: Tx) {
  const types = await tx.select({ id: ticketTypes.id, name: ticketTypes.name, description: ticketTypes.description }).from(ticketTypes)
    .where(and(eq(ticketTypes.status, "active"), eq(ticketTypes.portal, true))).orderBy(asc(ticketTypes.sortOrder), asc(ticketTypes.name));
  return { types, categories: (await activeCategories(tx)).map(({ id, parentId, name }) => ({ id, parentId, name })) };
}

/**
 * Mantém o tipo da organização (typeId) e o do sistema (type) coerentes. Com typeId, o do sistema vem dele;
 * só com type (IA, fluxo, API), usa o primeiro tipo ativo com aquele comportamento, se houver.
 */
export async function resolveType(tx: Tx, input: { typeId?: string; type: Base }): Promise<{ typeId: string | null; type: Base }> {
  if (input.typeId) {
    const [k] = await tx.select({ id: ticketTypes.id, baseType: ticketTypes.baseType }).from(ticketTypes)
      .where(and(eq(ticketTypes.id, input.typeId), eq(ticketTypes.status, "active"))).limit(1);
    if (!k) throw new BadRequestException({ code: "invalid_reference", field: "typeId" });
    return { typeId: k.id, type: k.baseType };
  }
  const [k] = await tx.select({ id: ticketTypes.id }).from(ticketTypes).where(and(eq(ticketTypes.baseType, input.type), eq(ticketTypes.status, "active")))
    .orderBy(asc(ticketTypes.sortOrder), asc(ticketTypes.name)).limit(1);
  return { typeId: k?.id ?? null, type: input.type };
}

/** Equipe padrão da classificação: vale a do nível mais específico que tiver uma. */
export async function defaultTeam(tx: Tx, categoryId: string): Promise<string | undefined> {
  const rows = await tx.select({ id: serviceCategories.id, parentId: serviceCategories.parentId, defaultTeamId: serviceCategories.defaultTeamId }).from(serviceCategories);
  return chain(rows, categoryId).find((c) => c.defaultTeamId)?.defaultTeamId ?? undefined;
}

/** Confere onde a categoria vai ficar: pai existente, sem ciclo e no máximo MAX_LEVELS níveis contando o que já está abaixo dela. */
export async function assertPlacement(tx: Tx, id: string | null, parentId: string | null | undefined) {
  if (!parentId) return;
  // Trava a árvore da organização: duas mudanças juntas poderiam fechar um ciclo.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('service_categories' || app_tenant_id()::text, 0))`);
  const rows = await tx.select({ id: serviceCategories.id, parentId: serviceCategories.parentId }).from(serviceCategories);
  const above = chain(rows, parentId);
  if (!above.length) throw new BadRequestException({ code: "invalid_reference", field: "parentId" });
  if (id && above.some((n) => n.id === id)) throw new BadRequestException({ code: "category_cycle" });
  const below = id ? Math.max(...rows.map((r) => chain(rows, r.id).findIndex((n) => n.id === id))) : 0;
  if (above.length + 1 + below > MAX_LEVELS) throw new BadRequestException({ code: "too_many_levels", max: MAX_LEVELS });
}
