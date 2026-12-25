/**
 * Nota interna que pede ao N1 para conferir a classificação quando a IA não a resolve sozinha (ADR-036).
 * É dado gravado no chamado, por isso o texto vem daqui e não das mensagens da tela.
 */
export type NoteLocale = "pt-BR" | "en" | "es";

export type ClassificationDoubt =
  | { kind: "none" }
  | { kind: "low"; category: string; confidence: number }
  | { kind: "partial"; category: string; confidence: number }
  | { kind: "unavailable"; quota: boolean };

const pct = (n: number) => `${Math.round(n * 100)}%`;

const TEXT = {
  "pt-BR": {
    title: "Verificar a classificação deste chamado",
    none: "A IA não encontrou, entre as categorias cadastradas, uma que sirva. O chamado está sem categoria.",
    low: (c: string, p: string) => `A IA não teve segurança para classificar. Sugestão não aplicada: ${c} (confiança ${p}).`,
    partial: (c: string, p: string) => `A IA classificou como ${c} (confiança ${p}), mas há níveis abaixo e não ficou claro qual é o certo.`,
    quota: "O limite diário de IA foi atingido e o chamado ficou sem categoria.",
    failed: "A IA não conseguiu analisar o chamado, que ficou sem categoria.",
    action: "N1: confira a categoria e ajuste se precisar.",
  },
  en: {
    title: "Check the classification of this ticket",
    none: "The AI found no registered category that fits. The ticket has no category.",
    low: (c: string, p: string) => `The AI was not sure enough to classify it. Suggestion not applied: ${c} (confidence ${p}).`,
    partial: (c: string, p: string) => `The AI classified it as ${c} (confidence ${p}), but there are levels below and it is not clear which one is right.`,
    quota: "The daily AI limit was reached and the ticket was left without a category.",
    failed: "The AI could not analyse the ticket, which was left without a category.",
    action: "L1: check the category and fix it if needed.",
  },
  es: {
    title: "Verificar la clasificación de este ticket",
    none: "La IA no encontró, entre las categorías registradas, una que sirva. El ticket está sin categoría.",
    low: (c: string, p: string) => `La IA no tuvo seguridad para clasificar. Sugerencia no aplicada: ${c} (confianza ${p}).`,
    partial: (c: string, p: string) => `La IA lo clasificó como ${c} (confianza ${p}), pero hay niveles por debajo y no quedó claro cuál es el correcto.`,
    quota: "Se alcanzó el límite diario de IA y el ticket quedó sin categoría.",
    failed: "La IA no logró analizar el ticket, que quedó sin categoría.",
    action: "N1: revise la categoría y ajústela si hace falta.",
  },
};

export function classificationNote(doubt: ClassificationDoubt, locale: NoteLocale = "pt-BR") {
  const t = TEXT[locale];
  const why = doubt.kind === "none" ? t.none
    : doubt.kind === "unavailable" ? (doubt.quota ? t.quota : t.failed)
    : t[doubt.kind](doubt.category, pct(doubt.confidence));
  return `${t.title}\n\n${why}\n\n${t.action}`;
}
