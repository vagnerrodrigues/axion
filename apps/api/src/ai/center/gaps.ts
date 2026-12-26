/**
 * Lacunas de conhecimento: assuntos de chamados recentes que nenhum artigo publicado cobre.
 * "Coberto" = algum artigo publicado e válido contém pelo menos metade das palavras do assunto.
 */
import { sql } from "drizzle-orm";
import type { Tx } from "@axion/db";
import { searchTerms } from "../../kb/kb.js";

export const GAP_DAYS = 90;
const SAMPLE = 200;
type Row = Record<string, unknown>;

export async function knowledgeGaps(tx: Tx, tenantId: string) {
  const list = (await tx.execute(sql`
    SELECT t.id, t.number, t.subject, t.created_at, t.status, c.name AS category FROM tickets t
    LEFT JOIN service_categories c ON c.tenant_id = t.tenant_id AND c.id = t.category_id
    WHERE t.tenant_id = ${tenantId} AND t.status <> 'cancelled' AND t.created_at >= now() - make_interval(days => ${GAP_DAYS}::int)
    ORDER BY t.created_at DESC LIMIT ${SAMPLE}`)) as unknown as Row[];
  const terms = new Map(list.map((t) => [String(t.id), searchTerms(String(t.subject))]));
  const pairs = [...terms].flatMap(([ticket, words]) => words.map((term) => ({ ticket, term, need: Math.max(1, Math.ceil(words.length / 2)) })));
  const covered = new Set(pairs.length ? ((await tx.execute(sql`
    SELECT DISTINCT q.ticket FROM jsonb_to_recordset(${JSON.stringify(pairs)}::jsonb) AS q(ticket text, term text, need int)
    JOIN kb_articles a ON a.tenant_id = ${tenantId} AND a.status = 'published' AND (a.valid_until IS NULL OR a.valid_until >= current_date)
      AND a.search @@ to_tsquery('simple', q.term || ':*')
    GROUP BY q.ticket, a.id, q.need HAVING count(*) >= q.need`)) as unknown as Row[]).map((r) => String(r.ticket)) : []);
  // Assunto sem palavra útil ("ok", "ajuda") não diz nada sobre a base: fica fora da conta.
  const judged = list.filter((t) => terms.get(String(t.id))!.length);
  const open = judged.filter((t) => !covered.has(String(t.id)));
  const groups = new Map<string, { category: string | null; tickets: { id: string; number: number; subject: string; solved: boolean }[] }>();
  for (const t of open) {
    const category = (t.category as string | null) ?? null;
    const g = groups.get(category ?? "") ?? { category, tickets: [] };
    g.tickets.push({ id: String(t.id), number: Number(t.number), subject: String(t.subject), solved: t.status === "resolved" || t.status === "closed" });
    groups.set(category ?? "", g);
  }
  return {
    days: GAP_DAYS, total: judged.length, uncovered: open.length,
    lastAt: open[0] ? new Date(open[0].created_at as string).toISOString() : null,
    groups: [...groups.values()].sort((a, b) => b.tickets.length - a.tickets.length).map((g) => ({ ...g, count: g.tickets.length, /* Só chamado resolvido vira rascunho: esses vêm primeiro. */ tickets: g.tickets.sort((a, b) => Number(b.solved) - Number(a.solved)).slice(0, 5) })),
  };
}
