import { searchTerms } from "../../kb/kb.js";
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

/** Roteiro do atendimento no portal: três perguntas conforme o tipo, busca na base e, sem solução, o chamado. */
const INTAKE = {
  "pt-BR": {
    hello: "Olá! Me conte o que te traz aqui. O que está acontecendo, ou do que você precisa?",
    incident: ["Sinto muito pelo transtorno, vamos ver isso juntos. Aparece alguma mensagem de erro? Se sim, escreva aqui como ela está na tela.", "Desde quando isso acontece? Mudou alguma coisa antes, como atualização, senha ou equipamento?", "Isso afeta só você ou mais pessoas? Alguma atividade está parada?"],
    service_request: ["Claro, vamos cuidar disso. Em qual sistema ou equipamento, e para que você vai usar?", "Para quando você precisa?", "É só para você ou para mais pessoas? Alguém precisa autorizar?"],
    article: "Achei uma orientação que pode ajudar:", solved: "Isso resolveu?", great: "Que bom que resolveu! Se precisar de algo mais, é só chamar.",
    none: "Obrigado pelas respostas. Não achei uma solução pronta, então montei o chamado para a equipe. Confira e confirme abaixo.",
    unsolved: "Entendi, então vamos passar para a equipe. Montei o chamado com o que você contou. Confira e confirme abaixo.", tried: "Já tentado sem sucesso",
    opened: (n: string) => "Combinado! O chamado %n já está com a equipe, que responde por ele. Se precisar de outra coisa, é só me contar.".replace("%n", n),
    pending: "Falta só confirmar: toque em Confirmar no cartão acima para abrir o chamado.",
    bye: "De nada! Se precisar de algo, é só me contar.",
  },
  en: {
    hello: "Hello! Tell me what brings you here. What is happening, or what do you need?",
    incident: ["Sorry about the trouble, let's look at it together. Is there an error message? If so, type it here as it appears on screen.", "Since when has this been happening? Did anything change before it, like an update, password or device?", "Does it affect only you or other people too? Is any work stopped?"],
    service_request: ["Sure, let's take care of it. In which system or device, and what will you use it for?", "When do you need it by?", "Is it just for you or for more people? Does anyone need to authorize it?"],
    article: "I found some guidance that may help:", solved: "Did that solve it?", great: "Glad it is solved! If you need anything else, just ask.",
    none: "Thanks for the answers. I did not find a ready solution, so I drafted the ticket for the team. Please check and confirm below.",
    unsolved: "Got it, let's hand it to the team. I drafted the ticket with what you told me. Please check and confirm below.", tried: "Already tried without success",
    opened: (n: string) => "All set! Ticket %n is with the team, and they will reply there. If you need anything else, just tell me.".replace("%n", n),
    pending: "One step left: press Confirm on the card above to open the ticket.",
    bye: "You're welcome! If you need anything, just tell me.",
  },
  es: {
    hello: "¡Hola! Cuénteme qué le trae por aquí. ¿Qué está pasando o qué necesita?",
    incident: ["Lamento el inconveniente, veámoslo juntos. ¿Aparece algún mensaje de error? Si es así, escríbalo aquí tal como está en la pantalla.", "¿Desde cuándo ocurre? ¿Cambió algo antes, como una actualización, contraseña o equipo?", "¿Le afecta solo a usted o a más personas? ¿Hay alguna actividad detenida?"],
    service_request: ["Claro, nos ocupamos. ¿En qué sistema o equipo, y para qué lo va a usar?", "¿Para cuándo lo necesita?", "¿Es solo para usted o para más personas? ¿Alguien debe autorizarlo?"],
    article: "Encontré una orientación que puede ayudar:", solved: "¿Eso lo resolvió?", great: "¡Qué bueno que se resolvió! Si necesita algo más, aquí estoy.",
    none: "Gracias por las respuestas. No encontré una solución lista, así que preparé el ticket para el equipo. Revíselo y confírmelo abajo.",
    unsolved: "Entendido, pasémoslo al equipo. Preparé el ticket con lo que me contó. Revíselo y confírmelo abajo.", tried: "Ya se intentó sin éxito",
    opened: (n: string) => "¡Listo! El ticket %n ya está con el equipo, que responderá por ahí. Si necesita otra cosa, cuénteme.".replace("%n", n),
    pending: "Solo falta confirmar: toque Confirmar en la tarjeta de arriba para abrir el ticket.",
    bye: "¡De nada! Si necesita algo, cuénteme.",
  },
} satisfies Record<Locale, unknown>;

const BROKEN = /\berr|falh|parou|parad[oa]|trav|n[ãa]o (?:est[áa]|abre|funciona|imprime|conecta|consig|entra|liga)|stopped|broken|fail|crash|not work|can'?t|cannot|won'?t|dej[óo] de|ca[íi]d[oa]|no (?:abre|funciona|imprime|puedo|conecta)/i;
const WANTED = /\b(?:preciso|gostaria|quero|queria|solicit\w*|nov[oa]|criar|instala\w*|need|would like|want|request|new|install|necesito|quisiera|quiero|nuev[oa]|crear)\b/i;
/** "ok", "obrigado", "pode abrir": encerra ou confirma, não descreve problema. */
const ACK = /^(?:(?:ok(?:ay|ey)?|certo|beleza|blz|show|perfeito|combinado|entendi|valeu|vlw|(?:muito )?obrigad[oa]|obg|brigad[oa]|sim|confirmo|pode abrir|pode ser|isso|t[áa] bom|thanks?(?: you)?|great|perfect|got it|yes|(?:muchas )?gracias|vale|listo|perfecto|s[íi]|de acuerdo)[\s!.,]*)+$/iu;
const kindOf = (s: string) => (!BROKEN.test(s) && WANTED.test(s) ? "service_request" as const : "incident" as const);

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

  /** Etapa do atendimento, lida da última fala do assistente. null = não há atendimento em andamento. */
  const intake = async (start: boolean): Promise<string | null> => {
    const s = INTAKE[r.locale];
    const said = (back: number) => r.history.at(-back)?.content ?? "";
    const last = said(2);
    const propose = (h: string[], qs: string[], tried?: string) => call("propose_ticket", {
      subject: h[0]!.replace(/\s+/g, " ").trim().slice(0, 120).padEnd(3, "."), type: kindOf(h[0]!),
      priority: /\b(?:todos|todas|everyone|everybody)\b/i.test(h[3]!) ? "high" : "medium",
      description: [h[0], ...qs.map((q, i) => `${q.replace(/^[^.?]*\. /, "")}\n${h[i + 1]}`), ...(tried ? [`${s.tried}: ${tried}`] : [])].join("\n\n").slice(0, 9000),
    });
    for (const qs of [s.incident, s.service_request]) {
      const step = qs.indexOf(last);
      if (step === 0 || step === 1) return qs[step + 1]!;
      if (step === 2) {
        const h = [said(7), said(5), said(3), text];
        const terms = searchTerms(h[0]!);
        const kb = await call<{ articles: { title: string; body: string; similarity: number | null }[] }>("search_knowledge", { q: h[0]!.slice(0, 300).padEnd(3) });
        // Sem modelo para julgar se o artigo serve, exige uma palavra do problema no título ou sentido bem próximo
        // (0,5: acima de tudo que ficou fora do assunto na medição da ADR-013).
        const a = kb?.articles.find((x) => (x.similarity ?? 0) >= 0.5 || terms.some((w) => x.title.toLowerCase().includes(w)));
        if (a) return `${s.article}\n\n**${a.title}**\n${a.body}\n\n${s.solved}`;
        return (await propose(h, qs)) ? s.none : help;
      }
    }
    if (last.endsWith(s.solved)) {
      if (/^\s*(?:sim|s[íi]|yes|yep|resolveu|funcionou|deu certo|obrigad[oa]|valeu|it did|solved|thanks|gracias)(?!\p{L})/iu.test(text) && !/(?<!\p{L})(?:n[ãa]o|not?|didn'?t)(?!\p{L})/iu.test(text)) return s.great;
      const h = [said(9), said(7), said(5), said(3)];
      return (await propose(h, s[kindOf(h[0]!)], /\*\*(.+?)\*\*/.exec(last)?.[1])) ? s.unsolved : help;
    }
    if (ACK.test(text.trim())) {
      const p = r.proposals?.findLast((x) => x.action === "portal.create_ticket" && (x.status === "approved" || x.status === "pending"));
      return p?.status === "approved" ? s.opened(p.summary) : p ? s.pending : s.bye;
    }
    if (!start) return null;
    return /^\s*(?:oi|ol[áa]|bom dia|boa (?:tarde|noite)|hi|hello|hey|hola|buen[oa]s?(?: \w+)?)[\s!.,]*$/i.test(text) ? s.hello : s[kindOf(text)][0]!;
  };

  const answer = async () => {
    const running = portal ? await intake(false) : null;
    if (running) return running;
    const open = /^(?:abr(?:ir|a|e)|cri(?:ar|a|e)|crear?|open|create)\s+(?:um |uma |a |an |un )?(?:novo |new |nuevo )?(?:chamado|ticket)\s*[:\-]?\s*(.+)/is.exec(text);
    if (open) return (await call("propose_ticket", { subject: open[1]!.trim().slice(0, 300), ...(portal ? { type: kindOf(open[1]!), priority: "medium" } : {}) })) ? t.proposed : help;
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
    if (portal && /^(?:ver |show |list(?:ar)? )?(?:os |the |los )?(?:meus chamados|my tickets|mis tickets)/i.test(text)) {
      const mine = await call<{ items: { number: number; subject: string }[] }>("search_tickets", {});
      return mine?.items.length ? `${t.found(String(mine.items.length))}\n${lines(mine.items)}` : t.none;
    }
    if (!portal && /resumo|resumen|summary|overview|opera[cç]|operations|aberto|abiert|open|urgen|sla/i.test(text)) {
      const o = await call<Overview>("operations_overview", {});
      if (o) return t.overview(o) + (o.needs_attention.length ? `\n\n${t.attention}\n${lines(o.needs_attention)}` : "");
    }
    return (portal && (await intake(true))) || help;
  };
  const out = await answer();
  for (const piece of out.match(/\S+\s*/g) ?? []) r.onText(piece);
  return out;
}
