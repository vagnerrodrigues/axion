/** Campos do artigo, na ordem em que aparecem no texto montado. */
export const SECTIONS = ["symptom", "cause", "solution", "steps", "notes"] as const;
export type Section = (typeof SECTIONS)[number];
export type Sections = Partial<Record<Section, string | null>>;

const LABELS: Record<"pt-BR" | "en" | "es", Record<Section, string>> = {
  "pt-BR": { symptom: "Sintoma", cause: "Causa", solution: "Solução", steps: "Passo a passo", notes: "Informações adicionais" },
  en: { symptom: "Symptom", cause: "Cause", solution: "Solution", steps: "Step by step", notes: "Additional information" },
  es: { symptom: "Síntoma", cause: "Causa", solution: "Solución", steps: "Paso a paso", notes: "Información adicional" },
};

/**
 * Texto do artigo, com cada campo preenchido sob o seu nome no idioma do artigo. Vazio = nenhum campo preenchido.
 * Só informações adicionais: sai sem nome, como texto corrido.
 */
export function composeBody(s: Sections, locale: keyof typeof LABELS): string {
  const filled = SECTIONS.filter((k) => s[k]?.trim());
  if (filled.length === 1 && filled[0] === "notes") return s.notes!.trim();
  return filled.map((k) => `${LABELS[locale][k]}:\n${s[k]!.trim()}`).join("\n\n");
}
