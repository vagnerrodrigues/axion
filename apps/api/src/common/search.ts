import { and, eq, or, sql, type Column, type SQL } from "drizzle-orm";
import { tickets } from "@axion/db";

/**
 * Busca de chamados igual para a equipe e para o portal (ADR-034): sem diferença de acento ou maiúscula,
 * acha pedaço de palavra, e número vale tanto para o número do chamado quanto para o texto ("rejeição 539").
 */
const FROM = "áàâãäéèêëíìîïóòôõöúùûüçñÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑ";
const TO = "aaaaaeeeeiiiiooooouuuucnaaaaaeeeeiiiiooooouuuucn";
const folded = (col: Column) => sql`translate(lower(${col}), ${FROM}, ${TO})`;

/** Mesma conta no JavaScript, caractere a caractere: o tamanho não muda, então as posições servem para recortar. */
export const fold = (s: string) => Array.from(s, (c) => { const i = FROM.indexOf(c); const r = i >= 0 ? TO[i]! : c.toLowerCase(); return r.length === c.length ? r : c; }).join("");

export const searchWords = (q: string) => fold(q).split(/\s+/).map((w) => w.replace(/^#+/, "")).filter(Boolean).slice(0, 8);

/** "3", "#3", "chamado 3", "ticket #3". Acima de 9 dígitos é outra coisa (chave de NF-e, CNPJ) e não cabe no número. */
export function searchNumber(q: string): number | null {
  const m = /^(?:chamado|ticket|n[º°o.]?)?\s*#?\s*(\d{1,9})$/i.exec(q.trim());
  return m ? Number(m[1]) : null;
}

const pattern = (word: string) => `%${word.replace(/[\\%_]/g, "\\$&")}%`;
export const has = (col: Column, word: string): SQL => sql`${folded(col)} like ${pattern(word)}`;

/** Assunto e descrição já dobrados, gravados pelo banco (coluna gerada, migração 0042). */
const inTicket = (word: string) => sql`${tickets}.search_text like ${pattern(word)}`;

/** Condição sobre `tickets`: cada palavra precisa aparecer no assunto, na descrição ou em um dos lugares de `also`. */
export function matches(q: string, also: (word: string) => SQL | undefined): SQL | undefined {
  const n = searchNumber(q);
  const words = searchWords(q);
  if (!words.length) return undefined;
  const text = and(...words.map((w) => or(inTicket(w), also(w))));
  if (n !== null && /#\s*\d+$/.test(q)) return eq(tickets.number, n); // "#3" é o número e mais nada
  return n === null ? text : or(eq(tickets.number, n), text);
}

/** Trecho em volta da palavra, para mostrar por que o resultado apareceu. */
export function excerpt(text: string, word: string, around = 60): string | null {
  const flat = text.replace(/\s+/g, " ").trim();
  const at = fold(flat).indexOf(word);
  if (at < 0) return null;
  const from = Math.max(0, at - around), to = Math.min(flat.length, at + word.length + around);
  return `${from ? "…" : ""}${flat.slice(from, to).trim()}${to < flat.length ? "…" : ""}`;
}
