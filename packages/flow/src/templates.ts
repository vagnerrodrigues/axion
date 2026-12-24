import { buildBpmn, type BuildFlow, type BuildNode } from "./build.js";

export const FLOW_LOCALES = ["pt-BR", "en", "es"] as const;
export type FlowLocale = (typeof FLOW_LOCALES)[number];
export const TEMPLATE_KEYS = ["blank", "sla_escalation", "critical_alert", "ai_first_reply", "customer_silence", "resolution_check", "monitoring_alert"] as const;
export type TemplateKey = (typeof TEMPLATE_KEYS)[number];

/** Textos em três idiomas, na ordem de FLOW_LOCALES. O fluxo nasce no idioma de quem cria e vira dado da organização. */
type T3 = readonly [pt: string, en: string, es: string];
type Tr = (t: T3) => string;

const END: T3 = ["Fim", "End", "Fin"];
const YES: T3 = ["Sim", "Yes", "Sí"];
const NO: T3 = ["Não", "No", "No"];

interface Template { name: T3; description: T3; build: (t: Tr) => { nodes: BuildNode[]; flows: BuildFlow[] } }

const TEMPLATES: Record<TemplateKey, Template> = {
  blank: {
    name: ["Fluxo em branco", "Blank flow", "Flujo en blanco"],
    description: ["Começa quando um chamado é aberto e avisa o responsável. Ponto de partida para montar o seu.",
      "Starts when a ticket is opened and notifies the assignee. A starting point for your own.",
      "Empieza cuando se abre un ticket y avisa al responsable. Punto de partida para armar el suyo."],
    build: (t) => ({
      nodes: [
        { id: "Start", kind: "start", at: [0, 0], trigger: "ticket.created", config: {}, name: t(["Chamado aberto", "Ticket opened", "Ticket abierto"]) },
        { id: "Notify", kind: "action", at: [1, 0], action: "notify", name: t(["Avisar responsável", "Notify assignee", "Avisar al responsable"]),
          config: { to: ["assignee"], title: t(["Chamado #{{ticket.number}} aberto", "Ticket #{{ticket.number}} opened", "Ticket #{{ticket.number}} abierto"]), body: "{{ticket.subject}}" } },
        { id: "End", kind: "end", at: [2, 0], name: t(END) },
      ],
      flows: [{ from: "Start", to: "Notify" }, { from: "Notify", to: "End" }],
    }),
  },
  sla_escalation: {
    name: ["Escalonamento de SLA", "SLA escalation", "Escalamiento de SLA"],
    description: ["60 minutos antes do prazo, avisa o responsável e a coordenação. Se o prazo passar sem solução, sobe a prioridade e pede contato com o cliente em 1 hora útil.",
      "60 minutes before the deadline, notifies the assignee and coordinators. If it passes unresolved, raises the priority and asks for customer contact within 1 business hour.",
      "60 minutos antes del plazo, avisa al responsable y a coordinación. Si vence sin solución, sube la prioridad y pide contactar al cliente en 1 hora hábil."],
    build: (t) => ({
      nodes: [
        { id: "Start", kind: "start", at: [0, 0], trigger: "sla.warning", config: { kind: "resolution", minutesBefore: 60 }, name: t(["60 min para o prazo", "60 min to deadline", "60 min para el plazo"]) },
        { id: "Warn", kind: "action", at: [1, 0], action: "notify", name: t(["Avisar responsável e coordenação", "Notify assignee and coordinators", "Avisar a responsable y coordinación"]),
          config: { to: ["assignee", "coordinators"], title: t(["SLA do #{{ticket.number}} vence em 1 hora", "SLA for #{{ticket.number}} is due in 1 hour", "El SLA del #{{ticket.number}} vence en 1 hora"]), body: "{{ticket.subject}}\n{{ticket.clientName}}" } },
        { id: "WaitResolved", kind: "message", at: [2, 0], message: "ticket.resolved", timeout: "PT1H", name: t(["Resolvido ou 1 h", "Resolved or 1 h", "Resuelto o 1 h"]) },
        { id: "Late", kind: "xor", at: [3, 0], name: t(["Prazo passou?", "Past deadline?", "¿Plazo vencido?"]) },
        { id: "Raise", kind: "action", at: [4, 0], action: "ticket.update", config: { priority: "critical", addTags: ["sla"] }, name: t(["Subir prioridade", "Raise priority", "Subir prioridad"]) },
        { id: "Contact", kind: "task", at: [5, 0], name: t(["Falar com o cliente", "Contact the customer", "Contactar al cliente"]),
          config: { assignee: "coordinator", dueIn: "PT1H", onOverdue: "escalate", instructions: t(["Explique a situação e combine o novo prazo.", "Explain the situation and agree on a new deadline.", "Explique la situación y acuerde el nuevo plazo."]) } },
        { id: "End", kind: "end", at: [6, 0], name: t(END) },
        { id: "EndOk", kind: "end", at: [4, 1], name: t(["Resolvido a tempo", "Resolved in time", "Resuelto a tiempo"]) },
      ],
      flows: [
        { from: "Start", to: "Warn" }, { from: "Warn", to: "WaitResolved" }, { from: "WaitResolved", to: "Late" },
        { from: "Late", to: "Raise", name: t(YES), when: "steps.WaitResolved.timedOut == true" },
        { from: "Late", to: "EndOk", name: t(NO), default: true },
        { from: "Raise", to: "Contact" }, { from: "Contact", to: "End" },
      ],
    }),
  },
  critical_alert: {
    name: ["Alerta de chamado crítico", "Critical ticket alert", "Alerta de ticket crítico"],
    description: ["Chamado crítico aberto: avisa a gestão na hora e cria a tarefa de assumir o atendimento em 15 minutos.",
      "Critical ticket opened: notifies management right away and creates a task to take ownership within 15 minutes.",
      "Ticket crítico abierto: avisa a la gestión al instante y crea la tarea de asumir la atención en 15 minutos."],
    build: (t) => ({
      nodes: [
        { id: "Start", kind: "start", at: [0, 0], trigger: "ticket.created", config: { filter: { priority: ["critical"] } }, name: t(["Chamado crítico aberto", "Critical ticket opened", "Ticket crítico abierto"]) },
        { id: "Alert", kind: "action", at: [1, 0], action: "notify", name: t(["Avisar a gestão", "Notify management", "Avisar a la gestión"]),
          config: { to: ["managers", "coordinators"], title: t(["Chamado crítico #{{ticket.number}}", "Critical ticket #{{ticket.number}}", "Ticket crítico #{{ticket.number}}"]), body: "{{ticket.subject}}\n{{ticket.clientName}}" } },
        { id: "Own", kind: "task", at: [2, 0], name: t(["Assumir o atendimento", "Take ownership", "Asumir la atención"]),
          config: { assignee: "coordinator", dueIn: "PT15M", businessHours: false, onOverdue: "escalate" } },
        { id: "End", kind: "end", at: [3, 0], name: t(END) },
      ],
      flows: [{ from: "Start", to: "Alert" }, { from: "Alert", to: "Own" }, { from: "Own", to: "End" }],
    }),
  },
  ai_first_reply: {
    name: ["Primeira resposta com IA", "AI first reply", "Primera respuesta con IA"],
    description: ["A IA lê o chamado novo e propõe resposta e prioridade. Nada vai para o cliente sem uma pessoa aprovar. Se rejeitar, vira tarefa para responder à mão.",
      "AI reads the new ticket and proposes a reply and priority. Nothing reaches the customer without a person approving. If rejected, it becomes a manual reply task.",
      "La IA lee el ticket nuevo y propone respuesta y prioridad. Nada llega al cliente sin que una persona lo apruebe. Si se rechaza, se crea una tarea para responder a mano."],
    build: (t) => ({
      nodes: [
        { id: "Start", kind: "start", at: [0, 0], trigger: "ticket.created", config: {}, name: t(["Chamado aberto", "Ticket opened", "Ticket abierto"]) },
        { id: "Propose", kind: "action", at: [1, 0], action: "ai.propose", name: t(["IA propõe, pessoa aprova", "AI proposes, person approves", "IA propone, persona aprueba"]),
          config: { instruction: t(["Escreva a primeira resposta ao cliente: confirme o entendimento e peça só o que faltar para resolver.", "Write the first reply to the customer: confirm understanding and ask only for what is missing.", "Escriba la primera respuesta al cliente: confirme el entendimiento y pida solo lo que falte."]), allow: ["reply", "priority"] } },
        { id: "Approved", kind: "xor", at: [2, 0], name: t(["Aprovada?", "Approved?", "¿Aprobada?"]) },
        { id: "End", kind: "end", at: [3, 0], name: t(END) },
        { id: "Manual", kind: "task", at: [3, 1], name: t(["Responder à mão", "Reply manually", "Responder a mano"]), config: { assignee: "technician", dueIn: "PT2H" } },
        { id: "EndManual", kind: "end", at: [4, 1], name: t(END) },
      ],
      flows: [
        { from: "Start", to: "Propose" }, { from: "Propose", to: "Approved" },
        { from: "Approved", to: "End", name: t(YES), when: 'steps.Propose.decision == "approved"' },
        { from: "Approved", to: "Manual", name: t(NO), default: true }, { from: "Manual", to: "EndManual" },
      ],
    }),
  },
  customer_silence: {
    name: ["Cliente sem resposta", "Customer went silent", "Cliente sin respuesta"],
    description: ["Aguardando cliente há 3 dias: lembra o cliente. Mais 2 dias sem retorno: a equipe decide se encerra.",
      "Waiting on the customer for 3 days: sends a reminder. 2 more days of silence: the team decides whether to close.",
      "3 días esperando al cliente: envía un recordatorio. 2 días más sin respuesta: el equipo decide si cierra."],
    build: (t) => ({
      nodes: [
        { id: "Start", kind: "start", at: [0, 0], trigger: "ticket.status_changed", config: { to: ["pending_customer"] }, name: t(["Aguardando cliente", "Waiting on customer", "Esperando al cliente"]) },
        { id: "Wait1", kind: "message", at: [1, 0], message: "customer.replied", timeout: "P3D", name: t(["Resposta ou 3 dias", "Reply or 3 days", "Respuesta o 3 días"]) },
        { id: "Silent1", kind: "xor", at: [2, 0], name: t(["Sem retorno?", "No reply?", "¿Sin respuesta?"]) },
        { id: "Remind", kind: "action", at: [3, 0], action: "ticket.comment", name: t(["Lembrar o cliente", "Remind the customer", "Recordar al cliente"]),
          config: { visibility: "public", body: t(["Olá, {{ticket.contactName}}! Ainda precisamos do seu retorno para seguir com o chamado #{{ticket.number}}.", "Hello, {{ticket.contactName}}! We still need your reply to move forward with ticket #{{ticket.number}}.", "¡Hola, {{ticket.contactName}}! Aún necesitamos su respuesta para seguir con el ticket #{{ticket.number}}."]) } },
        { id: "Wait2", kind: "message", at: [4, 0], message: "customer.replied", timeout: "P2D", name: t(["Resposta ou 2 dias", "Reply or 2 days", "Respuesta o 2 días"]) },
        { id: "Silent2", kind: "xor", at: [5, 0], name: t(["Sem retorno?", "No reply?", "¿Sin respuesta?"]) },
        { id: "Decide", kind: "task", at: [6, 0], name: t(["Encerrar o chamado?", "Close the ticket?", "¿Cerrar el ticket?"]),
          config: { assignee: "ticket_assignee", dueIn: "P1D", outcomes: [{ key: "close", label: t(["Encerrar", "Close", "Cerrar"]) }, { key: "keep", label: t(["Manter aberto", "Keep open", "Mantener abierto"]) }] } },
        { id: "Choice", kind: "xor", at: [7, 0], name: t(["Encerrar?", "Close?", "¿Cerrar?"]) },
        { id: "Close", kind: "action", at: [8, 0], action: "ticket.update", config: { status: "resolved", addTags: ["sem-retorno"] }, name: t(["Resolver", "Resolve", "Resolver"]) },
        { id: "End", kind: "end", at: [9, 0], name: t(END) },
        { id: "EndReply", kind: "end", at: [3, 1], name: t(["Cliente respondeu", "Customer replied", "Cliente respondió"]) },
        { id: "EndReply2", kind: "end", at: [6, 1], name: t(["Cliente respondeu", "Customer replied", "Cliente respondió"]) },
        { id: "EndKeep", kind: "end", at: [8, 1], name: t(["Segue aberto", "Stays open", "Sigue abierto"]) },
      ],
      flows: [
        { from: "Start", to: "Wait1" }, { from: "Wait1", to: "Silent1" },
        { from: "Silent1", to: "Remind", name: t(YES), when: 'steps.Wait1.timedOut == true && ticket.status == "pending_customer"' }, { from: "Silent1", to: "EndReply", name: t(NO), default: true },
        { from: "Remind", to: "Wait2" }, { from: "Wait2", to: "Silent2" },
        { from: "Silent2", to: "Decide", name: t(YES), when: 'steps.Wait2.timedOut == true && ticket.status == "pending_customer"' }, { from: "Silent2", to: "EndReply2", name: t(NO), default: true },
        { from: "Decide", to: "Choice" },
        { from: "Choice", to: "Close", name: t(YES), when: 'steps.Decide.outcome == "close"' }, { from: "Choice", to: "EndKeep", name: t(NO), default: true },
        { from: "Close", to: "End" },
      ],
    }),
  },
  resolution_check: {
    name: ["Conferência da solução", "Resolution check", "Verificación de la solución"],
    description: ["Chamado crítico ou alto resolvido: em paralelo, avisa a gestão e pede a revisão da coordenação. Se reprovar, reabre o chamado.",
      "Critical or high ticket resolved: in parallel, notifies management and asks coordinators to review. If rejected, reopens the ticket.",
      "Ticket crítico o alto resuelto: en paralelo, avisa a la gestión y pide revisión a coordinación. Si se rechaza, reabre el ticket."],
    build: (t) => ({
      nodes: [
        { id: "Start", kind: "start", at: [0, 0], trigger: "ticket.status_changed", config: { to: ["resolved"], filter: { priority: ["critical", "high"] } }, name: t(["Resolvido", "Resolved", "Resuelto"]) },
        { id: "Fork", kind: "and", at: [1, 0] },
        { id: "Tell", kind: "action", at: [2, 1], action: "notify", name: t(["Avisar a gestão", "Notify management", "Avisar a la gestión"]),
          config: { to: ["managers"], title: t(["#{{ticket.number}} resolvido, em conferência", "#{{ticket.number}} resolved, under review", "#{{ticket.number}} resuelto, en verificación"]), body: "{{ticket.subject}}" } },
        { id: "Review", kind: "task", at: [2, 0], name: t(["Conferir a solução", "Review the solution", "Verificar la solución"]),
          config: { assignee: "coordinator", dueIn: "PT4H", outcomes: [{ key: "ok", label: t(["Solução confere", "Looks good", "Solución correcta"]) }, { key: "reopen", label: t(["Reabrir", "Reopen", "Reabrir"]) }] } },
        { id: "Join", kind: "and", at: [3, 0] },
        { id: "Ok", kind: "xor", at: [4, 0], name: t(["Reabrir?", "Reopen?", "¿Reabrir?"]) },
        { id: "Reopen", kind: "action", at: [5, 1], action: "ticket.update", config: { status: "open" }, name: t(["Reabrir chamado", "Reopen ticket", "Reabrir ticket"]) },
        { id: "End", kind: "end", at: [5, 0], name: t(END) },
        { id: "EndReopen", kind: "end", at: [6, 1], name: t(["Reaberto", "Reopened", "Reabierto"]) },
      ],
      flows: [
        { from: "Start", to: "Fork" }, { from: "Fork", to: "Review" }, { from: "Fork", to: "Tell" }, { from: "Review", to: "Join" }, { from: "Tell", to: "Join" },
        { from: "Join", to: "Ok" }, { from: "Ok", to: "Reopen", name: t(YES), when: 'steps.Review.outcome == "reopen"' }, { from: "Ok", to: "End", name: t(NO), default: true },
        { from: "Reopen", to: "EndReopen" },
      ],
    }),
  },
  monitoring_alert: {
    name: ["Alerta de monitoramento vira chamado", "Monitoring alert opens a ticket", "Alerta de monitoreo abre un ticket"],
    description: ["Outro sistema (Zabbix, Grafana, ERP) chama o endereço do fluxo: abre o chamado com os campos title e message do JSON e avisa a coordenação.",
      "Another system (Zabbix, Grafana, ERP) calls the flow's address: opens a ticket with the title and message fields of the JSON and notifies coordinators.",
      "Otro sistema (Zabbix, Grafana, ERP) llama a la dirección del flujo: abre el ticket con los campos title y message del JSON y avisa a coordinación."],
    build: (t) => ({
      nodes: [
        { id: "Start", kind: "start", at: [0, 0], trigger: "webhook.received", config: {}, name: t(["Alerta recebido", "Alert received", "Alerta recibida"]) },
        { id: "Open", kind: "action", at: [1, 0], action: "ticket.create", name: t(["Abrir chamado", "Open ticket", "Abrir ticket"]),
          config: { subject: "{{event.body.title}}", description: "{{event.body.message}}", type: "incident", priority: "high" } },
        { id: "Tell", kind: "action", at: [2, 0], action: "notify", name: t(["Avisar a coordenação", "Notify coordinators", "Avisar a coordinación"]),
          config: { to: ["coordinators"], title: t(["Alerta virou o chamado #{{ticket.number}}", "Alert became ticket #{{ticket.number}}", "La alerta abrió el ticket #{{ticket.number}}"]), body: "{{ticket.subject}}" } },
        { id: "End", kind: "end", at: [3, 0], name: t(END) },
      ],
      flows: [{ from: "Start", to: "Open" }, { from: "Open", to: "Tell" }, { from: "Tell", to: "End" }],
    }),
  },
};

const pick = (locale: FlowLocale): Tr => { const i = Math.max(0, FLOW_LOCALES.indexOf(locale)); return (t) => t[i]!; };

export function listTemplates(locale: FlowLocale) {
  const t = pick(locale);
  return TEMPLATE_KEYS.map((key) => ({ key, name: t(TEMPLATES[key].name), description: t(TEMPLATES[key].description), xml: templateXml(key, locale) }));
}
export function templateXml(key: TemplateKey, locale: FlowLocale): string {
  const t = pick(locale);
  return buildBpmn({ id: `axion_${key}`, name: t(TEMPLATES[key].name), ...TEMPLATES[key].build(t) });
}
