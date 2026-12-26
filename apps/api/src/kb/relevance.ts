/**
 * Quais artigos devolvidos pela busca tratam mesmo da pergunta. A nota do modelo de vetores sozinha não separa
 * (certo e errado se sobrepõem, ver ADR-013), então ela é somada às palavras da pergunta que aparecem no título e no texto.
 */

/** Palavras de quem pergunta, sem assunto: não podem aproximar nem afastar artigo. */
const FILLER = new Set(("a o os as um uns uma umas de da do das dos em no na nos nas e ou que qual quais como para pra por com sem " +
  "eu me meu minha nosso nossa voce voces ele ela isso isto esse essa este esta aqui ali la sim nao ok mas tambem entao agora ja ainda " +
  "quero queria gostaria preciso precisava saber sei consigo consegue conseguir posso pode poderia faz fazer faco feito ajuda ajudar ensina explica explicar " +
  "onde quando porque pois sobre algum alguma novo nova novos novas favor obrigado obrigada ola oi bom boa dia tarde noite " +
  "sap business one b1 sistema tela base conhecimento artigo artigos olhou olhar olha procurou procurar verificou verificar consultou consultar " +
  "esta estou foi ser tem ter estao deu dando fica ficou parou funciona funcionar funcionando problema erro " +
  "the and for not with this that how what when where can you please need want know help " +
  "como cual donde cuando quiero necesito saber puedo hacer ayuda una los las del por favor").split(" "));

export const normalize = (s: string) => s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");

/** Começo da palavra: "importo", "importar" e "importação" viram "impor". */
const stem = (w: string) => (/^\d+$/.test(w) ? w : w.slice(0, Math.max(3, Math.min(w.length - 2, 6))));

export function questionTerms(q: string): string[] {
  const words = (normalize(q).match(/[\p{L}\p{N}]{2,}/gu) ?? []).filter((w) => !FILLER.has(w));
  return [...new Set(words.map(stem))];
}

const coverage = (terms: string[], text: string) => {
  const words = normalize(text).match(/[\p{L}\p{N}]{2,}/gu) ?? [];
  return terms.filter((t) => words.some((w) => w.startsWith(t))).length / terms.length;
};

export interface Candidate { title: string; body: string; similarity: number | null }

export const TITLE_WEIGHT = 0.6, BODY_WEIGHT = 0.15;
/** Nota mínima (sentido + palavras) para o artigo contar como resposta. Medida com o BGE-M3 nos artigos reais. */
export const MIN_SCORE = 0.9;
/** Sem nota de sentido (busca semântica desligada ou nada parecido): pelo menos metade da pergunta no título. */
export const MIN_WORDS_SCORE = 0.45;
/** Um segundo artigo só entra se empatar de perto com o melhor: nunca completa a resposta com assunto vizinho. */
const CLOSE = 0.96;
const MAX_ARTICLES = 2;

export function relevanceScore(question: string, a: Candidate) {
  const terms = questionTerms(question);
  if (!terms.length) return 0;
  return (a.similarity ?? 0) + TITLE_WEIGHT * coverage(terms, a.title) + BODY_WEIGHT * coverage(terms, `${a.title}\n${a.body}`);
}

export function pickRelevant<T extends Candidate>(question: string, hits: T[]): T[] {
  const min = hits.some((h) => h.similarity !== null) ? MIN_SCORE : MIN_WORDS_SCORE;
  const scored = hits.map((h) => ({ h, score: relevanceScore(question, h) })).filter((x) => x.score >= min).sort((a, b) => b.score - a.score);
  return scored.filter((x) => x.score >= scored[0]!.score * CLOSE).slice(0, MAX_ARTICLES).map((x) => x.h);
}
