import type { HistoryEvent, Message, Status, TicketStatusTime } from "./api";

/** Contas do resumo do chamado, separadas da tela para poderem ser testadas. */
const FINISHED: Status[] = ["resolved", "closed", "cancelled"];
export const isFinished = (s: Status) => FINISHED.includes(s);

/** Reabertura: saiu de resolvido/fechado/cancelado para um status em andamento, por qualquer caminho. */
export function countReopenings(events: HistoryEvent[]): number {
  return events.filter((e) => {
    const s = (e.metadata?.changes as { status?: { from: Status; to: Status } } | undefined)?.status;
    return !!s && isFinished(s.from) && !isFinished(s.to);
  }).length;
}

export function countMessages(messages: Pick<Message, "visibility" | "authorType">[]) {
  const notes = messages.filter((m) => m.visibility === "internal").length;
  const client = messages.filter((m) => m.visibility === "public" && m.authorType === "contact").length;
  return { notes, client, team: messages.length - notes - client };
}

/** Com quem o chamado ficou enquanto estava em andamento (o tempo depois de encerrado não conta). */
export function handlers(spans: TicketStatusTime["spans"], business: boolean) {
  const by = new Map<string | null, number>();
  for (const s of spans) {
    if (isFinished(s.status)) continue;
    by.set(s.assigneeName, (by.get(s.assigneeName) ?? 0) + (business ? s.businessMinutes : s.minutes));
  }
  return [...by].map(([name, minutes]) => ({ name, minutes })).sort((a, b) => b.minutes - a.minutes);
}

/** done = cumprido (ou não) · open = ainda dá tempo · late = passou do prazo. */
export function deadline(due: string | null, doneAt: string | null, breached: boolean, now: number): "none" | "onTime" | "late" | "pending" {
  if (!due) return "none";
  if (breached || (doneAt ? Date.parse(doneAt) : now) > Date.parse(due)) return "late";
  return doneAt ? "onTime" : "pending";
}
