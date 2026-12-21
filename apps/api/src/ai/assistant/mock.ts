import type { ChatRequest, Locale } from "./assistant.types.js";

/**
 * Assistente de demonstração e testes: palavras-chave em vez de modelo, sem rede. As consultas são as
 * ferramentas de verdade, então os dados mostrados são reais; o que não existe aqui é entender a pergunta.
 */
const T = {
  "pt-BR": {
    overview: (o: Overview) => `Agora são **${o.tickets.open}** chamados em aberto, ${o.tickets.unassigned} sem responsável e ${o.tickets.breached} com SLA estourado. Hoje entraram ${o.tickets.openedToday} e foram resolvidos ${o.tickets.closedToday}.`,
    attention: "Pedem atenção:", found: (n: string) => `Encontrei ${n} chamado(s):`, none: "Não encontrei chamados com esses termos.",
    ticket: (t: Ticket) => `#${t.number}: **${t.subject}**\n- Status: ${t.status}\n- Prioridade: ${t.priority}` + (t.client === undefined ? "" : `\n- Empresa: ${t.client ?? "não informada"}\n- Responsável: ${t.assignee ?? "ninguém"}`),
    notFound: "Não encontrei esse chamado.", proposed: "Montei a proposta de chamado abaixo. Ele só é aberto quando você confirmar.",
    portalHelp: "Estou em modo de demonstração e só reconheço pedidos simples: \"meus chamados\", \"#123\" ou \"abrir chamado: impressora parada\".",
    help: "Estou em modo de demonstração e só reconheço pedidos simples: \"resumo da operação\", \"#123\", \"procurar nota fiscal\" ou \"abrir chamado: impressora parada\".",
  },
  en: {
    overview: (o: Overview) => `There are **${o.tickets.open}** open tickets right now, ${o.tickets.unassigned} unassigned and ${o.tickets.breached} past SLA. Today ${o.tickets.openedToday} came in and ${o.tickets.closedToday} were resolved.`,
    attention: "These need attention:", found: (n: string) => `I found ${n} ticket(s):`, none: "I found no tickets with those terms.",
    ticket: (t: Ticket) => `#${t.number}: **${t.subject}**\n- Status: ${t.status}\n- Priority: ${t.priority}` + (t.client === undefined ? "" : `\n- Company: ${t.client ?? "not set"}\n- Assignee: ${t.assignee ?? "nobody"}`),
    notFound: "I could not find that ticket.", proposed: "I drafted the ticket below. It is only opened when you confirm.",
    portalHelp: "I am in demo mode and only recognize simple requests: \"my tickets\", \"#123\" or \"open ticket: printer down\".",
    help: "I am in demo mode and only recognize simple requests: \"operations summary\", \"#123\", \"search invoice\" or \"open ticket: printer down\".",
  },
  es: {
    overview: (o: Overview) => `Ahora hay **${o.tickets.open}** tickets abiertos, ${o.tickets.unassigned} sin responsable y ${o.tickets.breached} con SLA vencido. Hoy entraron ${o.tickets.openedToday} y se resolvieron ${o.tickets.closedToday}.`,
    attention: "Requieren atención:", found: (n: string) => `Encontré ${n} ticket(s):`, none: "No encontré tickets con esos términos.",
    ticket: (t: Ticket) => `#${t.number}: **${t.subject}**\n- Estado: ${t.status}\n- Prioridad: ${t.priority}` + (t.client === undefined ? "" : `\n- Empresa: ${t.client ?? "sin informar"}\n- Responsable: ${t.assignee ?? "nadie"}`),
    notFound: "No encontré ese ticket.", proposed: "Preparé la propuesta de ticket a continuación. Solo se abre cuando usted confirme.",
    portalHelp: "Estoy en modo de demostración y solo reconozco pedidos simples: \"mis tickets\", \"#123\" o \"abrir ticket: impresora caída\".",
    help: "Estoy en modo de demostración y solo reconozco pedidos simples: \"resumen de la operación\", \"#123\", \"buscar factura\" o \"abrir ticket: impresora caída\".",
  },
} satisfies Record<Locale, unknown>;

interface Overview { tickets: Record<"open" | "unassigned" | "breached" | "openedToday" | "closedToday", number>; needs_attention: { number: number; subject: string }[] }
interface Ticket { number: number; subject: string; status: string; priority: string; client?: string | null; assignee?: string | null }

export async function mockChat(r: ChatRequest): Promise<string> {
  const t = T[r.locale];
  const text = r.history.at(-1)?.content ?? "";
  const call = async <R>(name: string, input: unknown): Promise<R | null> => {
    const out = await r.run(name, input);
    return out.isError ? null : (JSON.parse(out.content) as R);
  };
  const portal = !r.tools.some((x) => x.name === "operations_overview");
  const help = portal ? t.portalHelp : t.help;
  const lines = (rows: { number: number; subject: string }[]) => rows.map((x) => `- #${x.number} ${x.subject}`).join("\n");

  const answer = async () => {
    const open = /^(?:abr(?:ir|a|e)|cri(?:ar|a|e)|crear?|open|create)\s+(?:um |uma |a |an |un )?(?:novo |new |nuevo )?(?:chamado|ticket)\s*[:\-]?\s*(.+)/is.exec(text);
    if (open) return (await call("propose_ticket", { subject: open[1]!.trim().slice(0, 300) })) ? t.proposed : help;
    const n = /#(\d{1,9})/.exec(text);
    if (n) {
      const tk = await call<Ticket>("get_ticket", { number: Number(n[1]) });
      return tk ? t.ticket(tk) : t.notFound;
    }
    const search = /^(?:procur\w*|busc\w*|search|find)\s+(?:por |for )?(.+)/is.exec(text);
    if (search) {
      const found = await call<{ items: { number: number; subject: string }[]; has_more: boolean }>("search_tickets", { q: search[1]!.trim().slice(0, 200) });
      return found?.items.length ? `${t.found(`${found.items.length}${found.has_more ? "+" : ""}`)}\n${lines(found.items)}` : t.none;
    }
    if (portal && /chamado|ticket/i.test(text)) {
      const mine = await call<{ items: { number: number; subject: string }[] }>("search_tickets", {});
      return mine?.items.length ? `${t.found(String(mine.items.length))}\n${lines(mine.items)}` : t.none;
    }
    if (!portal && /resumo|resumen|summary|overview|opera[cç]|operations|aberto|abiert|open|urgen|sla/i.test(text)) {
      const o = await call<Overview>("operations_overview", {});
      if (o) return t.overview(o) + (o.needs_attention.length ? `\n\n${t.attention}\n${lines(o.needs_attention)}` : "");
    }
    return help;
  };
  const out = await answer();
  for (const piece of out.match(/\S+\s*/g) ?? []) r.onText(piece);
  return out;
}
