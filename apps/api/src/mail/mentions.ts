export interface Mentionable { identityId: string; name: string }

const WORD = /[\p{L}\p{N}_]/u;

/**
 * Quem foi citado no texto: "@" + nome completo da pessoa, sem diferenciar maiúsculas.
 * Entre nomes que começam igual vale o mais longo ("@Ana Paula" não cita "Ana").
 * Homônimos: vale quem a tela escolheu (chosen); sem escolha, todos.
 */
export function findMentions(body: string, people: Mentionable[], chosen: string[] = []): string[] {
  const text = body.normalize("NFC").toLocaleLowerCase();
  const byName = new Map<string, string[]>();
  for (const p of people) {
    const name = p.name.normalize("NFC").trim().toLocaleLowerCase();
    if (name) byName.set(name, [...(byName.get(name) ?? []), p.identityId]);
  }
  const names = [...byName.keys()].sort((a, b) => b.length - a.length);
  const out = new Set<string>();
  for (let at = text.indexOf("@"); at >= 0; at = text.indexOf("@", at + 1)) {
    if (at > 0 && WORD.test(text[at - 1]!)) continue; // e-mail, não citação
    const name = names.find((n) => text.startsWith(n, at + 1) && !WORD.test(text[at + 1 + n.length] ?? ""));
    if (!name) continue;
    const ids = byName.get(name)!;
    const picked = ids.filter((id) => chosen.includes(id));
    for (const id of picked.length ? picked : ids) out.add(id);
  }
  return [...out];
}
