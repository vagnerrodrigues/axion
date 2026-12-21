/**
 * Lê a descrição montada pelo atendimento em conversa do portal: o problema no primeiro bloco e,
 * depois, blocos "pergunta?\nresposta" ou "Rótulo: valor". É só apresentação: se o texto não
 * tiver esse formato (IA real, formulário manual), devolve null e a tela mostra a descrição inteira.
 */
export interface Intake { problem: string; answers: { question: string; answer: string }[]; notes: string[] }

export function parseIntake(text: string | null | undefined): Intake | null {
  if (!text?.trim()) return null;
  const blocks = text.replace(/\r\n/g, "\n").split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
  if (blocks.length < 2) return null;
  const [problem, ...restBlocks] = blocks;
  const answers: Intake["answers"] = [];
  const notes: string[] = [];
  for (const b of restBlocks) {
    const lines = b.split("\n");
    const first = lines[0]!.trim();
    if (lines.length >= 2 && first.includes("?")) { answers.push({ question: first, answer: lines.slice(1).join("\n").trim() }); continue; }
    const label = /^([^:\n?]{3,60}):\s+([\s\S]+)$/.exec(b);
    if (label && answers.length) { answers.push({ question: label[1]!.trim(), answer: label[2]!.trim() }); continue; }
    notes.push(b);
  }
  return answers.length ? { problem: problem!, answers, notes } : null;
}
