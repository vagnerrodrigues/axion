/** Leitura do fluxo de eventos e do texto formatado do assistente. Sem React, para testar sozinho. */

export interface Ref { kind: "ticket" | "client" | "contact" | "problem" | "change"; id: string; key: string; label: string }

/** Separa os eventos `data:` já completos; o que sobrou volta em `rest` para juntar com o próximo pedaço. */
export function splitEvents(buffer: string): { events: unknown[]; rest: string } {
  const parts = buffer.replaceAll("\r\n", "\n").split("\n\n");
  const rest = parts.pop() ?? "";
  const events = parts.flatMap((p) => {
    const data = p.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
    if (!data) return []; // comentário de keep-alive
    try { return [JSON.parse(data) as unknown]; } catch { return []; }
  });
  return { events, rest };
}

export type Inline = { type: "text" | "bold"; text: string } | { type: "ref"; ref: Ref; text: string };
export type Block = { type: "p"; lines: Inline[][] } | { type: "ul" | "ol"; items: Inline[][] };

const PATHS: Record<Ref["kind"], string> = { ticket: "/tickets", client: "/clients", contact: "/contacts", problem: "/problems", change: "/changes" };
/** `base` é "/portal" no portal do cliente. */
export const refHref = (r: Pick<Ref, "kind" | "id">, base = "") => `${base}${PATHS[r.kind]}/${r.id}`;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Texto da linha em pedaços. Link só nasce de registro que a API devolveu (refs): endereço ou imagem
 * escritos no texto continuam texto puro.
 */
function inline(text: string, refs: Ref[]): Inline[] {
  const byKey = new Map(refs.map((r) => [r.key, r]));
  const keys = [...byKey.keys()].sort((a, b) => b.length - a.length).map(escape);
  const finder = keys.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${keys.join("|")})(?![\\p{L}\\p{N}])`, "gu") : null;
  const out: Inline[] = [];
  const push = (s: string, type: "text" | "bold") => {
    let last = 0;
    if (finder) for (const m of s.matchAll(finder)) {
      if (m.index > last) out.push({ type, text: s.slice(last, m.index) });
      out.push({ type: "ref", ref: byKey.get(m[0])!, text: m[0] });
      last = m.index + m[0].length;
    }
    if (last < s.length) out.push({ type, text: s.slice(last) });
  };
  text.split(/\*\*(.+?)\*\*/).forEach((s, i) => { if (s) push(s, i % 2 ? "bold" : "text"); });
  return out;
}

export function parseText(text: string, refs: Ref[] = []): Block[] {
  const blocks: Block[] = [];
  let open = false; // linha em branco encerra o parágrafo
  for (const line of text.split("\n")) {
    if (!line.trim()) { open = false; continue; }
    const item = /^\s*(?:([-*•])|(\d+)[.)])\s+(.*)$/.exec(line);
    const last = blocks.at(-1);
    if (item) {
      const type = item[1] ? "ul" : "ol";
      if (last && last.type === type) last.items.push(inline(item[3]!, refs));
      else blocks.push({ type, items: [inline(item[3]!, refs)] });
      open = false;
    } else if (open && last?.type === "p") last.lines.push(inline(line, refs));
    else { blocks.push({ type: "p", lines: [inline(line, refs)] }); open = true; }
  }
  return blocks;
}
