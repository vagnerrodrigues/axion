import type { ChatRequest, Locale } from "./assistant.types.js";

/**
 * Número de chamado só existe depois de gravado no banco, e modelo pequeno inventa um ao propor ("Chamado
 * proposto: #1"). Instrução não basta: o texto passa por aqui antes de chegar à tela, à voz e ao histórico.
 * Fica o número que veio de registro (ferramenta, conversa, contexto); o resto sai.
 */
const NEW_TICKET: Record<Locale, string> = { "pt-BR": "novo chamado", en: "new ticket", es: "nuevo ticket" };

/** "#1", "chamado #1", "chamado número 1", "número do chamado: 1" e "chamado 1." */
const MENTION = /(?<![\p{L}\p{N}_/&])(?:(?<label>(?:n[úu]mero (?:do |de |del )?(?:chamado|ticket)|ticket number)(?:\s*(?:é|es|is))?\s*:?\s*#?|(?:chamado|ticket)\s+(?:(?:de )?(?:n[úu]mero|number|n[º°]\.?)\s*:?\s*#?|#))(?<a>\d{1,9})|#(?<b>\d{1,9})|(?<word>chamado|ticket)\s+(?<c>\d{1,9})(?=\s*(?:[.,;:!?)\]—–]|$)(?!\d)))(?![\p{L}\p{N}_])/giu;
/** Logo antes do número: está falando do chamado que ainda vai nascer. */
const PROPOSING = /(?:(?:propost[oa]|proposed|propuest[oa]|rascunho|draft|borrador)[^.!?\n,;]{0,20}|(?:novo|nuevo|new)\s+(?:chamado|ticket)\s*[:(-]?\s*|(?:vou|irei|posso|voy a|will|going to)\s+(?:abrir|open)\s+(?:(?:o|um|el|un|a|the)\s+)?(?:(?:novo|nuevo|new)\s+)?(?:(?:chamado|ticket)\s*)?[:(-]?\s*)$/iu;
/** Maior que qualquer menção: o que ficou para trás disso já não muda com o resto da resposta. */
const HOLD = 64;
/** Onde uma menção pode estar; e o fim de texto que ainda pode virar uma (palavra pela metade, espaço ou parêntese). */
const MAYBE = /#|\d|n[úu]mero|chamado|ticket/i;
const OPEN_END = /(?:(?<![\p{L}])(?:c|ch|cha|cham|chama|chamad|t|ti|tic|tick|ticke|n|n[úu]|n[úu]m|n[úu]me|n[úu]mer))?$/iu;

/** Até onde o texto já pode ir para a tela e para a voz. */
function safeLength(text: string) {
  const from = Math.max(0, text.length - HOLD);
  const near = MAYBE.exec(text.slice(from));
  const upTo = near ? from + near.index : text.length;
  return text.slice(0, upTo).replace(OPEN_END, "").replace(/[\s(*]+$/, "").length;
}

export function cleanNumbers(text: string, known: ReadonlySet<number>, locale: Locale, newFrom = Infinity): string {
  let out = "", at = 0;
  for (const m of text.matchAll(MENTION)) {
    const g = m.groups!;
    const before = text.slice(Math.max(0, m.index - 80), m.index);
    const word = g.word ?? /chamado|ticket/i.exec(g.label ?? "")?.[0];
    const lead = g.label && /^n[úu]mero|^ticket number/i.test(g.label) ? "" : word ?? "";
    if (known.has(Number(g.a ?? g.b ?? g.c)) && m.index < newFrom && !PROPOSING.test(before + lead)) continue;
    let head = text.slice(at, m.index), end = m.index + m[0].length;
    let put = lead;
    if (!put) {
      const dash = /^\s*[—–-]\s*/.exec(text.slice(end));
      if (/\(\s*$/.test(head) && text[end] === ")") { head = head.replace(/\s*\(\s*$/, ""); end++; }
      else if (/:\s*\**$/.test(before) || dash) { end += dash?.[0].length ?? 0; if (!dash) head = head.replace(/[ \t]+(\**)$/, "$1"); }
      else put = /(?:^|[.!?\n])\s*\**$/.test(before) ? NEW_TICKET[locale].replace(/^./, (c) => c.toUpperCase()) : NEW_TICKET[locale];
    }
    out += head + put;
    at = end;
  }
  return out + text.slice(at);
}

const numbersIn = (text: string, into: Set<number>) => {
  for (const m of text.matchAll(/(?:#|"number":\s*|(?:chamado|ticket)\s+)(\d{1,9})/gi)) into.add(Number(m[1]));
};

/** Embrulha a conversa: `push` recebe o texto do modelo e só libera o que já foi conferido. */
export function ticketNumberGuard(r: Pick<ChatRequest, "history" | "context" | "locale" | "run" | "onText">) {
  const known = new Set<number>();
  for (const m of r.history) numbersIn(m.content, known);
  numbersIn(r.context, known);
  let raw = "", sent = 0, newFrom = Infinity;
  const release = (all: boolean, from = newFrom) => {
    const clean = cleanNumbers(raw, known, r.locale, from);
    const cut = all ? clean.length : safeLength(clean);
    if (cut > sent) { r.onText(clean.slice(sent, cut)); sent = cut; }
    return clean;
  };
  return {
    push(delta: string) { raw += delta; release(false); },
    run: (async (name, input) => {
      const out = await r.run(name, input);
      if (!out.isError) {
        numbersIn(out.content, known);
        if (name === "propose_ticket") newFrom = Math.min(newFrom, raw.length);
      }
      return out;
    }) satisfies ChatRequest["run"],
    /** Solta o que faltava. Se há chamado novo proposto, o texto final não cita número nenhum. */
    end() {
      release(true);
      return cleanNumbers(raw, known, r.locale, newFrom === Infinity ? Infinity : 0);
    },
  };
}
