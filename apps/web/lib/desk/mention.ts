/** Citações com "@" na caixa de mensagem. Quem decide quem é avisado é a API (mail/mentions.ts, mesma regra). */
export interface Mentionable { identityId: string; name: string }

const WORD = /[\p{L}\p{N}_]/u;
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();
const low = (s: string) => s.normalize("NFC").toLocaleLowerCase();

/** O "@…" que está sendo digitado antes do cursor, ou null. */
export function mentionQuery(text: string, cursor: number): { start: number; query: string } | null {
  const before = text.slice(0, cursor);
  const start = before.lastIndexOf("@");
  if (start < 0 || (start > 0 && WORD.test(before[start - 1]!))) return null;
  const query = before.slice(start + 1);
  return query.length > 60 || query.includes("\n") || query.startsWith(" ") ? null : { start, query };
}

/** Sugestões: começo do nome ou de qualquer palavra dele, ignorando acento. Nome já completo fecha o menu. */
export function suggest<T extends Mentionable>(people: T[], query: string, max = 6): T[] {
  const q = fold(query);
  if (q.endsWith(" ") && people.some((p) => fold(p.name) === q.trimEnd())) return [];
  return people.filter((p) => { const n = fold(p.name); return n.startsWith(q) || n.split(/\s+/).some((w) => w.startsWith(q)); }).slice(0, max);
}

/** Nomes citados no texto: o mais longo vence; "a@b" é e-mail, não citação. */
export function mentionedNames(text: string, people: Mentionable[]): string[] {
  const names = [...new Map(people.map((p) => [low(p.name.trim()), p.name.trim()])).entries()].filter(([k]) => k).sort((a, b) => b[0].length - a[0].length);
  const body = low(text);
  const out = new Set<string>();
  for (let at = body.indexOf("@"); at >= 0; at = body.indexOf("@", at + 1)) {
    if (at > 0 && WORD.test(body[at - 1]!)) continue;
    const hit = names.find(([k]) => body.startsWith(k, at + 1) && !WORD.test(body[at + 1 + k.length] ?? ""));
    if (hit) out.add(hit[1]);
  }
  return [...out];
}
