import type { FlowKind } from "./catalog.js";
import type { FormField } from "./form.js";
import { buildBpmn, type BuildFlow, type BuildLane, type BuildNode } from "./build.js";

export const FLOW_LOCALES = ["pt-BR", "en", "es"] as const;
export type FlowLocale = (typeof FLOW_LOCALES)[number];
export const TEMPLATE_KEYS = ["blank", "sla_escalation", "critical_alert", "ai_first_reply", "customer_silence", "auto_close", "resolution_check", "monitoring_alert", "process_blank", "purchase_request", "client_onboarding", "proposal_approval", "sap_b1_golive"] as const;
export type TemplateKey = (typeof TEMPLATE_KEYS)[number];

/** Textos em três idiomas, na ordem de FLOW_LOCALES. O fluxo nasce no idioma de quem cria e vira dado da organização. */
type T3 = readonly [pt: string, en: string, es: string];
type Tr = (t: T3) => string;

const END: T3 = ["Fim", "End", "Fin"];
const YES: T3 = ["Sim", "Yes", "Sí"];
const REQUESTER: T3 = ["Solicitante", "Requester", "Solicitante"];
const NO: T3 = ["Não", "No", "No"];

interface Template { kind?: FlowKind; name: T3; description: T3; build: (t: Tr) => { nodes: BuildNode[]; flows: BuildFlow[]; lanes?: BuildLane[] } }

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
  auto_close: {
    name: ["Fechamento automático", "Automatic closing", "Cierre automático"],
    description: ["Chamado resolvido há 3 dias sem ser reaberto: fecha sozinho. O prazo, os clientes, as filas e as prioridades são configuráveis.",
      "Ticket resolved for 3 days without being reopened: closes by itself. The wait, clients, queues and priorities can be configured.",
      "Ticket resuelto hace 3 días sin reabrirse: se cierra solo. El plazo, los clientes, las colas y las prioridades son configurables."],
    build: (t) => ({
      nodes: [
        { id: "Start", kind: "start", at: [0, 0], trigger: "ticket.status_changed", config: { to: ["resolved"] }, name: t(["Resolvido", "Resolved", "Resuelto"]) },
        { id: "Wait", kind: "message", at: [1, 0], message: "ticket.status_changed", timeout: "P3D", name: t(["Mudou de status ou 3 dias", "Status changed or 3 days", "Cambió de estado o 3 días"]) },
        { id: "Still", kind: "xor", at: [2, 0], name: t(["Segue resolvido?", "Still resolved?", "¿Sigue resuelto?"]) },
        { id: "Close", kind: "action", at: [3, 0], action: "ticket.update", config: { status: "closed" }, name: t(["Fechar chamado", "Close ticket", "Cerrar ticket"]) },
        { id: "End", kind: "end", at: [4, 0], name: t(["Fechado", "Closed", "Cerrado"]) },
        { id: "EndChanged", kind: "end", at: [3, 1], name: t(["Mudou antes do prazo", "Changed before the deadline", "Cambió antes del plazo"]) },
      ],
      flows: [
        { from: "Start", to: "Wait" }, { from: "Wait", to: "Still" },
        { from: "Still", to: "Close", name: t(YES), when: 'steps.Wait.timedOut == true && ticket.status == "resolved"' }, { from: "Still", to: "EndChanged", name: t(NO), default: true },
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
  process_blank: {
    kind: "process",
    name: ["Processo em branco", "Blank process", "Proceso en blanco"],
    description: ["Um formulário de início e uma tarefa. Ponto de partida para desenhar o seu processo.",
      "A start form and one task. A starting point to design your own process.",
      "Un formulario de inicio y una tarea. Punto de partida para diseñar su proceso."],
    build: (t) => ({
      lanes: [
        { id: "LaneStarter", name: t(REQUESTER), rows: 1, assignee: "starter" },
        { id: "LaneTeam", name: t(["Atendimento", "Fulfilment", "Atención"]), rows: 1, assignee: "coordinator" },
      ],
      nodes: [
        { id: "Start", kind: "start", at: [0, 0], trigger: "form.submitted", name: t(["Solicitação", "Request", "Solicitud"]),
          config: { title: "{{data.assunto}}", form: [
            { key: "assunto", label: t(["Assunto", "Subject", "Asunto"]), type: "text", required: true },
            { key: "detalhes", label: t(["Detalhes", "Details", "Detalles"]), type: "textarea" }] } },
        { id: "Do", kind: "task", at: [1, 1], name: t(["Atender a solicitação", "Handle the request", "Atender la solicitud"]), config: { assignee: "lane" } },
        { id: "End", kind: "end", at: [2, 1], name: t(END) },
      ],
      flows: [{ from: "Start", to: "Do" }, { from: "Do", to: "End" }],
    }),
  },
  purchase_request: {
    kind: "process",
    name: ["Solicitação de compra", "Purchase request", "Solicitud de compra"],
    description: ["Pedido com itens, aprovação do gestor, segunda aprovação acima de 5.000, devolução para correção e registro da compra.",
      "Request with items, manager approval, second approval above 5,000, return for correction and purchase record.",
      "Pedido con ítems, aprobación del gestor, segunda aprobación por encima de 5.000, devolución para corregir y registro de la compra."],
    build: (t) => {
      const ask: FormField[] = [
        { key: "assunto", label: t(["O que você precisa comprar?", "What do you need to buy?", "¿Qué necesita comprar?"]), type: "text", required: true },
        { key: "itens", label: t(["Itens", "Items", "Ítems"]), type: "table", required: true, columns: [
          { key: "descricao", label: t(["Descrição", "Description", "Descripción"]), type: "text", required: true },
          { key: "quantidade", label: t(["Quantidade", "Quantity", "Cantidad"]), type: "number", required: true },
          { key: "valor", label: t(["Valor total", "Total amount", "Importe total"]), type: "money", required: true }] },
        { key: "para_quando", label: t(["Para quando?", "Needed by", "¿Para cuándo?"]), type: "date" },
        { key: "justificativa", label: t(["Justificativa", "Reason", "Justificación"]), type: "textarea", required: true },
        { key: "cotacoes", label: t(["Cotações", "Quotes", "Cotizaciones"]), type: "file" },
      ];
      const decide = [{ key: "approved", label: t(["Aprovar", "Approve", "Aprobar"]) }, { key: "fix", label: t(["Devolver para correção", "Return for correction", "Devolver para corregir"]), commentRequired: true }, { key: "rejected", label: t(["Reprovar", "Reject", "Rechazar"]), commentRequired: true }];
      return {
        lanes: [
          { id: "LaneStarter", name: t(REQUESTER), rows: 1, assignee: "starter" },
          { id: "LaneManager", name: t(["Gestor", "Manager", "Gestor"]), rows: 2, assignee: "manager" },
          { id: "LaneBoard", name: t(["Diretoria", "Directors", "Dirección"]), rows: 1, assignee: "admin" },
          { id: "LaneBuyer", name: t(["Compras", "Purchasing", "Compras"]), rows: 1, assignee: "coordinator" },
        ],
        nodes: [
          { id: "Start", kind: "start", at: [0, 0], trigger: "form.submitted", name: t(["Pedido de compra", "Purchase request", "Pedido de compra"]), config: { title: "{{data.assunto}}", form: ask } },
          { id: "Manager", kind: "task", at: [1, 1], name: t(["Aprovação do gestor", "Manager approval", "Aprobación del gestor"]), config: { assignee: "lane", dueIn: "PT8H", outcomes: decide } },
          { id: "Decision", kind: "xor", at: [2, 1], name: t(["Aprovado?", "Approved?", "¿Aprobado?"]) },
          { id: "Fix", kind: "task", at: [2, 0], name: t(["Corrigir o pedido", "Fix the request", "Corregir el pedido"]), config: { assignee: "lane", form: ask } },
          { id: "Limit", kind: "xor", at: [3, 1], name: t(["Acima de 5.000?", "Above 5,000?", "¿Más de 5.000?"]) },
          { id: "Board", kind: "task", at: [3, 3], name: t(["Aprovação da diretoria", "Director approval", "Aprobación de dirección"]), config: { assignee: "lane", dueIn: "PT16H", outcomes: decide.filter((o) => o.key !== "fix") } },
          { id: "BoardOk", kind: "xor", at: [4, 3], name: t(["Autorizado?", "Authorized?", "¿Autorizado?"]) },
          { id: "Buy", kind: "task", at: [6, 4], name: t(["Fazer a compra", "Place the order", "Realizar la compra"]), config: { assignee: "lane", form: [
            { key: "fornecedor", label: t(["Fornecedor", "Supplier", "Proveedor"]), type: "text", required: true },
            { key: "numero_pedido", label: t(["Número do pedido", "Order number", "Número de pedido"]), type: "text", required: true },
            { key: "previsao_entrega", label: t(["Previsão de entrega", "Expected delivery", "Entrega prevista"]), type: "date" },
            { key: "comprovante", label: t(["Pedido ou nota fiscal", "Order or invoice", "Pedido o factura"]), type: "file" }] } },
          { id: "TellOk", kind: "action", at: [7, 4], action: "notify", name: t(["Avisar solicitante", "Notify requester", "Avisar al solicitante"]),
            config: { to: ["starter"], title: t(["Compra feita: {{data.assunto}}", "Purchase placed: {{data.assunto}}", "Compra realizada: {{data.assunto}}"]), body: "{{data.fornecedor}} · {{data.numero_pedido}}" } },
          { id: "End", kind: "end", at: [8, 4], name: t(["Comprado", "Purchased", "Comprado"]) },
          { id: "TellNo", kind: "action", at: [4, 2], action: "notify", name: t(["Avisar reprovação", "Notify rejection", "Avisar el rechazo"]),
            config: { to: ["starter"], title: t(["Compra não aprovada: {{data.assunto}}", "Purchase not approved: {{data.assunto}}", "Compra no aprobada: {{data.assunto}}"]) } },
          { id: "EndNo", kind: "end", at: [5, 2], name: t(["Não aprovado", "Not approved", "No aprobado"]) },
        ],
        flows: [
          { from: "Start", to: "Manager" }, { from: "Manager", to: "Decision" },
          { from: "Decision", to: "Limit", name: t(YES), when: 'steps.Manager.outcome == "approved"' },
          { from: "Decision", to: "Fix", name: t(["Corrigir", "Fix", "Corregir"]), when: 'steps.Manager.outcome == "fix"' },
          { from: "Decision", to: "TellNo", name: t(NO), default: true },
          { from: "Fix", to: "Manager" },
          { from: "Limit", to: "Board", name: t(YES), when: "totals.itens.valor > 5000" }, { from: "Limit", to: "Buy", name: t(NO), default: true, side: true },
          { from: "Board", to: "BoardOk" }, { from: "BoardOk", to: "Buy", name: t(YES), when: 'steps.Board.outcome == "approved"' }, { from: "BoardOk", to: "TellNo", name: t(NO), default: true },
          { from: "Buy", to: "TellOk" }, { from: "TellOk", to: "End" }, { from: "TellNo", to: "EndNo" },
        ],
      };
    },
  },
  client_onboarding: {
    kind: "process",
    name: ["Onboarding de cliente", "Customer onboarding", "Incorporación de cliente"],
    description: ["Da venda ao primeiro atendimento: plano, contrato e SLA, acessos e levantamento do ambiente em paralelo, reunião de início.",
      "From sale to first ticket: plan, contract and SLA, access and environment survey in parallel, kickoff meeting.",
      "De la venta a la primera atención: plan, contrato y SLA, accesos y relevamiento del entorno en paralelo, reunión de inicio."],
    build: (t) => ({
      lanes: [
        { id: "LaneSales", name: t(["Comercial", "Sales", "Comercial"]), rows: 1, assignee: "starter" },
        { id: "LaneCoord", name: t(["Coordenação", "Coordination", "Coordinación"]), rows: 1, assignee: "coordinator" },
        { id: "LaneTech", name: t(["Equipe técnica", "Technical team", "Equipo técnico"]), rows: 2, assignee: "technician" },
      ],
      nodes: [
        { id: "Start", kind: "start", at: [0, 0], trigger: "form.submitted", name: t(["Cliente novo", "New customer", "Cliente nuevo"]), config: { title: "{{data.empresa}}", form: [
          { key: "empresa", label: t(["Empresa", "Company", "Empresa"]), type: "text", required: true },
          { key: "cnpj", label: t(["CNPJ", "Tax ID (CNPJ)", "CNPJ"]), type: "text", format: "cnpj" },
          { key: "contato", label: t(["Contato principal", "Main contact", "Contacto principal"]), type: "text", required: true },
          { key: "email", label: t(["E-mail do contato", "Contact email", "Correo del contacto"]), type: "text", format: "email", required: true },
          { key: "servicos", label: t(["Serviços contratados", "Services sold", "Servicios contratados"]), type: "multiselect", required: true, options: [t(["Suporte", "Support", "Soporte"]), t(["Projeto", "Project", "Proyecto"]), t(["Infraestrutura", "Infrastructure", "Infraestructura"]), "SAP Business One"] },
          { key: "inicio", label: t(["Início do contrato", "Contract start", "Inicio del contrato"]), type: "date", required: true },
          { key: "contrato", label: t(["Contrato assinado", "Signed contract", "Contrato firmado"]), type: "file" },
          { key: "combinados", label: t(["O que foi combinado na venda", "What was agreed in the sale", "Lo acordado en la venta"]), type: "textarea" }] } },
        { id: "Plan", kind: "task", at: [1, 1], name: t(["Planejar a entrada", "Plan the onboarding", "Planificar la entrada"]), config: { assignee: "lane", dueIn: "PT8H", form: [
          { key: "responsavel", label: t(["Responsável pelo cliente", "Account owner", "Responsable del cliente"]), type: "person", required: true },
          { key: "data_kickoff", label: t(["Data da reunião de início", "Kickoff date", "Fecha de la reunión de inicio"]), type: "date", required: true }] } },
        { id: "Split", kind: "and", at: [2, 1] },
        { id: "Contract", kind: "task", at: [3, 1], name: t(["Cadastrar contrato e SLA", "Set up contract and SLA", "Registrar contrato y SLA"]), config: { assignee: "lane", dueIn: "PT16H", form: [
          { key: "contrato_cadastrado", label: t(["Empresa, contrato e SLA conferidos no AXION", "Company, contract and SLA checked in AXION", "Empresa, contrato y SLA revisados en AXION"]), type: "boolean", required: true }] } },
        { id: "Access", kind: "task", at: [3, 2], name: t(["Criar acessos", "Create access", "Crear accesos"]), config: { assignee: "lane", dueIn: "PT16H",
          instructions: t(["Usuários do portal, VPN e contas de suporte. Não escreva senhas aqui.", "Portal users, VPN and support accounts. Do not write passwords here.", "Usuarios del portal, VPN y cuentas de soporte. No escriba contraseñas aquí."]), form: [
          { key: "acessos", label: t(["Acessos criados", "Access created", "Accesos creados"]), type: "textarea", required: true }] } },
        { id: "Survey", kind: "task", at: [3, 3], name: t(["Levantar o ambiente", "Survey the environment", "Relevar el entorno"]), config: { assignee: "lane", dueIn: "PT24H", form: [
          { key: "ambiente", label: t(["Servidores, sistemas e versões", "Servers, systems and versions", "Servidores, sistemas y versiones"]), type: "textarea", required: true },
          { key: "riscos", label: t(["Riscos encontrados", "Risks found", "Riesgos encontrados"]), type: "textarea" },
          { key: "inventario", label: t(["Inventário", "Inventory", "Inventario"]), type: "file" }] } },
        { id: "Join", kind: "and", at: [4, 1] },
        { id: "Kickoff", kind: "task", at: [5, 1], name: t(["Reunião de início", "Kickoff meeting", "Reunión de inicio"]), config: { assignee: "lane", form: [
          { key: "ata", label: t(["Ata", "Minutes", "Acta"]), type: "file" }, { key: "pendencias", label: t(["Pendências", "Open items", "Pendientes"]), type: "textarea" }] } },
        { id: "Tell", kind: "action", at: [6, 1], action: "notify", name: t(["Avisar o comercial", "Notify sales", "Avisar a comercial"]), config: { to: ["starter", "coordinators"], title: t(["Cliente pronto para atendimento: {{data.empresa}}", "Customer ready for support: {{data.empresa}}", "Cliente listo para la atención: {{data.empresa}}"]), body: "{{data.responsavel.name}}" } },
        { id: "End", kind: "end", at: [7, 1], name: t(["Em atendimento", "Live", "En atención"]) },
      ],
      flows: [{ from: "Start", to: "Plan" }, { from: "Plan", to: "Split" }, { from: "Split", to: "Contract" }, { from: "Split", to: "Access" }, { from: "Split", to: "Survey" },
        { from: "Contract", to: "Join" }, { from: "Access", to: "Join" }, { from: "Survey", to: "Join" }, { from: "Join", to: "Kickoff" }, { from: "Kickoff", to: "Tell" }, { from: "Tell", to: "End" }],
    }),
  },
  proposal_approval: {
    kind: "process",
    name: ["Aprovação de proposta", "Proposal approval", "Aprobación de propuesta"],
    description: ["Gestor aprova valor e margem, diretoria entra com desconto acima de 10%, e a resposta do cliente fica registrada.",
      "Manager approves amount and margin, directors step in above a 10% discount, and the customer's answer is recorded.",
      "El gestor aprueba valor y margen, la dirección interviene con descuento superior al 10%, y la respuesta del cliente queda registrada."],
    build: (t) => {
      const ask: FormField[] = [
        { key: "cliente", label: t(["Cliente", "Customer", "Cliente"]), type: "text", required: true },
        { key: "objeto", label: t(["O que está sendo proposto", "What is being proposed", "Qué se propone"]), type: "text", required: true },
        { key: "valor", label: t(["Valor", "Amount", "Valor"]), type: "money", required: true, min: 0 },
        { key: "desconto", label: t(["Desconto (%)", "Discount (%)", "Descuento (%)"]), type: "number", required: true, min: 0, max: 100 },
        { key: "margem", label: t(["Margem prevista (%)", "Expected margin (%)", "Margen previsto (%)"]), type: "number", required: true, max: 100 },
        { key: "validade", label: t(["Validade da proposta", "Valid until", "Validez de la propuesta"]), type: "date" },
        { key: "proposta", label: t(["Proposta", "Proposal", "Propuesta"]), type: "file", required: true },
        { key: "condicoes", label: t(["Condições especiais", "Special terms", "Condiciones especiales"]), type: "textarea" },
      ];
      const decide = [{ key: "approved", label: t(["Aprovar", "Approve", "Aprobar"]) }, { key: "fix", label: t(["Devolver para ajuste", "Return for changes", "Devolver para ajustar"]), commentRequired: true }, { key: "rejected", label: t(["Reprovar", "Reject", "Rechazar"]), commentRequired: true }];
      return {
        lanes: [
          { id: "LaneSeller", name: t(["Vendedor", "Salesperson", "Vendedor"]), rows: 1, assignee: "starter" },
          { id: "LaneManager", name: t(["Gestor", "Manager", "Gestor"]), rows: 2, assignee: "manager" },
          { id: "LaneBoard", name: t(["Diretoria", "Directors", "Dirección"]), rows: 1, assignee: "admin" },
        ],
        nodes: [
          { id: "Start", kind: "start", at: [0, 0], trigger: "form.submitted", name: t(["Proposta pronta", "Proposal ready", "Propuesta lista"]), config: { title: "{{data.cliente}}: {{data.objeto}}", form: ask } },
          { id: "Manager", kind: "task", at: [1, 1], name: t(["Aprovação do gestor", "Manager approval", "Aprobación del gestor"]), config: { assignee: "lane", notStarter: true, dueIn: "PT8H", outcomes: decide } },
          { id: "Decision", kind: "xor", at: [2, 1], name: t(["Aprovada?", "Approved?", "¿Aprobada?"]) },
          { id: "Fix", kind: "task", at: [2, 0], name: t(["Ajustar a proposta", "Adjust the proposal", "Ajustar la propuesta"]), config: { assignee: "lane", form: ask } },
          { id: "Limit", kind: "xor", at: [3, 1], name: t(["Desconto > 10%?", "Discount > 10%?", "¿Descuento > 10%?"]) },
          { id: "Board", kind: "task", at: [3, 3], name: t(["Aprovação da diretoria", "Director approval", "Aprobación de dirección"]), config: { assignee: "lane", dueIn: "PT16H", outcomes: decide.filter((o) => o.key !== "fix") } },
          { id: "BoardOk", kind: "xor", at: [4, 3], name: t(["Autorizada?", "Authorized?", "¿Autorizada?"]) },
          { id: "TellNo", kind: "action", at: [4, 2], action: "notify", name: t(["Avisar reprovação", "Notify rejection", "Avisar el rechazo"]), config: { to: ["starter"], title: t(["Proposta não aprovada: {{case.title}}", "Proposal not approved: {{case.title}}", "Propuesta no aprobada: {{case.title}}"]) } },
          { id: "EndNo", kind: "end", at: [5, 2], name: t(["Não aprovada", "Not approved", "No aprobada"]) },
          { id: "Send", kind: "task", at: [6, 0], name: t(["Enviar ao cliente", "Send to the customer", "Enviar al cliente"]), config: { assignee: "lane", dueIn: "PT8H", form: [
            { key: "enviada_em", label: t(["Enviada em", "Sent on", "Enviada el"]), type: "date", required: true }] } },
          { id: "Answer", kind: "task", at: [7, 0], name: t(["Registrar a resposta", "Record the answer", "Registrar la respuesta"]), config: { assignee: "lane", outcomes: [
            { key: "won", label: t(["Cliente aceitou", "Customer accepted", "El cliente aceptó"]) }, { key: "lost", label: t(["Cliente recusou", "Customer declined", "El cliente rechazó"]), commentRequired: true }] } },
          { id: "Result", kind: "xor", at: [8, 0], name: t(["Fechou?", "Closed?", "¿Se cerró?"]) },
          { id: "Won", kind: "end", at: [9, 0], name: t(["Ganha", "Won", "Ganada"]) }, { id: "Lost", kind: "end", at: [9, 1], name: t(["Perdida", "Lost", "Perdida"]) },
        ],
        flows: [
          { from: "Start", to: "Manager" }, { from: "Manager", to: "Decision" },
          { from: "Decision", to: "Limit", name: t(YES), when: 'steps.Manager.outcome == "approved"' }, { from: "Decision", to: "Fix", name: t(["Ajustar", "Adjust", "Ajustar"]), when: 'steps.Manager.outcome == "fix"' },
          { from: "Decision", to: "TellNo", name: t(NO), default: true }, { from: "Fix", to: "Manager" },
          { from: "Limit", to: "Board", name: t(YES), when: "data.desconto > 10" }, { from: "Limit", to: "Send", name: t(NO), default: true },
          { from: "Board", to: "BoardOk" }, { from: "BoardOk", to: "Send", name: t(YES), when: 'steps.Board.outcome == "approved"', side: true }, { from: "BoardOk", to: "TellNo", name: t(NO), default: true },
          { from: "TellNo", to: "EndNo" }, { from: "Send", to: "Answer" }, { from: "Answer", to: "Result" },
          { from: "Result", to: "Won", name: t(YES), when: 'steps.Answer.outcome == "won"' }, { from: "Result", to: "Lost", name: t(NO), default: true },
        ],
      };
    },
  },
  sap_b1_golive: {
    kind: "process",
    name: ["Go-live SAP Business One", "SAP Business One go-live", "Go-live SAP Business One"],
    description: ["Migração, fiscal e treinamento em paralelo, decisão de go/no-go, cutover e cinco dias de operação assistida até o aceite.",
      "Migration, tax and training in parallel, go/no-go decision, cutover and five days of hypercare until sign-off.",
      "Migración, fiscal y capacitación en paralelo, decisión de go/no-go, cutover y cinco días de operación asistida hasta la aceptación."],
    build: (t) => ({
      lanes: [
        { id: "LanePm", name: t(["Gerente do projeto", "Project manager", "Gerente del proyecto"]), rows: 1, assignee: "starter" },
        { id: "LaneTeam", name: t(["Consultoria", "Consulting", "Consultoría"]), rows: 3, assignee: "coordinator" },
        { id: "LaneBoard", name: t(["Comitê", "Steering", "Comité"]), rows: 1, assignee: "manager" },
      ],
      nodes: [
        { id: "Start", kind: "start", at: [0, 0], trigger: "form.submitted", name: t(["Preparar go-live", "Prepare go-live", "Preparar go-live"]), config: { title: "{{data.cliente}}: go-live", form: [
          { key: "cliente", label: t(["Cliente", "Customer", "Cliente"]), type: "text", required: true },
          { key: "data_golive", label: t(["Data do go-live", "Go-live date", "Fecha del go-live"]), type: "date", required: true },
          { key: "banco", label: t(["Banco de dados", "Database", "Base de datos"]), type: "select", required: true, options: ["SAP HANA", "Microsoft SQL Server"] },
          { key: "versao", label: t(["Versão e patch", "Version and patch", "Versión y parche"]), type: "text", required: true },
          { key: "modulos", label: t(["Módulos no escopo", "Modules in scope", "Módulos en el alcance"]), type: "multiselect", required: true, options: [t(["Financeiro", "Finance", "Finanzas"]), t(["Vendas", "Sales", "Ventas"]), t(["Compras", "Purchasing", "Compras"]), t(["Estoque", "Inventory", "Inventario"]), t(["Produção", "Production", "Producción"]), "MRP", t(["Fiscal", "Tax", "Fiscal"])] },
          { key: "plano_cutover", label: t(["Plano de cutover", "Cutover plan", "Plan de cutover"]), type: "file", required: true }] } },
        { id: "Split", kind: "and", at: [1, 1] },
        { id: "Data", kind: "task", at: [2, 1], name: t(["Validar a migração", "Validate the migration", "Validar la migración"]), config: { assignee: "lane", form: [
          { key: "cadastros_ok", label: t(["Parceiros de negócio e itens conferidos", "Business partners and items checked", "Socios de negocios y artículos revisados"]), type: "boolean", required: true },
          { key: "saldos_ok", label: t(["Saldos contábeis, títulos e estoque batem", "Ledger balances, open items and stock match", "Saldos contables, partidas abiertas y stock coinciden"]), type: "boolean", required: true },
          { key: "evidencias", label: t(["Evidências", "Evidence", "Evidencias"]), type: "file" }] } },
        { id: "Tax", kind: "task", at: [2, 2], name: t(["Homologar fiscal e integrações", "Certify tax and integrations", "Homologar fiscal e integraciones"]), config: { assignee: "lane", form: [
          { key: "nota_teste", label: t(["Nota fiscal de teste autorizada", "Test invoice authorized", "Factura de prueba autorizada"]), type: "boolean", required: true },
          { key: "integracoes", label: t(["Integrações testadas e resultado", "Integrations tested and result", "Integraciones probadas y resultado"]), type: "textarea", required: true }] } },
        { id: "Training", kind: "task", at: [2, 3], name: t(["Treinar usuários-chave", "Train key users", "Capacitar usuarios clave"]), config: { assignee: "lane", form: [
          { key: "treinados", label: t(["Pessoas treinadas", "People trained", "Personas capacitadas"]), type: "number", required: true, min: 0 },
          { key: "lista_presenca", label: t(["Lista de presença", "Attendance list", "Lista de asistencia"]), type: "file" }] } },
        { id: "Join", kind: "and", at: [3, 1] },
        { id: "GoNoGo", kind: "task", at: [4, 4], name: "Go / no-go", config: { assignee: "lane", dueIn: "PT8H", outcomes: [
          { key: "go", label: t(["Go: seguir para o cutover", "Go: proceed to cutover", "Go: seguir al cutover"]) }, { key: "no_go", label: t(["No-go: tratar pendências", "No-go: fix open items", "No-go: resolver pendientes"]), commentRequired: true }] } },
        { id: "Decision", kind: "xor", at: [5, 4], name: t(["Vai?", "Go?", "¿Va?"]) },
        { id: "Fix", kind: "task", at: [5, 0], name: t(["Tratar pendências", "Fix open items", "Resolver pendientes"]), config: { assignee: "lane", form: [
          { key: "plano_acao", label: t(["O que foi resolvido", "What was resolved", "Qué se resolvió"]), type: "textarea", required: true }, { key: "data_golive", label: t(["Data do go-live", "Go-live date", "Fecha del go-live"]), type: "date", required: true }] } },
        { id: "Cutover", kind: "task", at: [6, 1], name: t(["Executar o cutover", "Run the cutover", "Ejecutar el cutover"]), config: { assignee: "lane", form: [
          { key: "backup_ok", label: t(["Backup feito e restauração testada", "Backup taken and restore tested", "Backup hecho y restauración probada"]), type: "boolean", required: true },
          { key: "primeira_nota", label: t(["Primeira nota em produção autorizada", "First production invoice authorized", "Primera factura en producción autorizada"]), type: "boolean", required: true },
          { key: "ocorrencias", label: t(["Ocorrências", "Incidents", "Incidencias"]), type: "textarea" }] } },
        { id: "Hypercare", kind: "timer", at: [7, 1], duration: "P5D", name: t(["Operação assistida", "Hypercare", "Operación asistida"]) },
        { id: "Close", kind: "task", at: [8, 1], name: t(["Encerrar e colher o aceite", "Close and get sign-off", "Cerrar y obtener la aceptación"]), config: { assignee: "lane", dueIn: "PT16H", form: [
          { key: "aceite", label: t(["Termo de aceite", "Sign-off document", "Acta de aceptación"]), type: "file", required: true }, { key: "pendencias", label: t(["Pendências para o suporte", "Open items for support", "Pendientes para soporte"]), type: "textarea" }] } },
        { id: "Tell", kind: "action", at: [9, 1], action: "notify", name: t(["Avisar o encerramento", "Announce completion", "Avisar el cierre"]), config: { to: ["starter", "managers", "coordinators"], title: t(["Go-live concluído: {{data.cliente}}", "Go-live completed: {{data.cliente}}", "Go-live concluido: {{data.cliente}}"]), body: "{{data.pendencias}}" } },
        { id: "End", kind: "end", at: [10, 1], name: t(["Em produção", "In production", "En producción"]) },
      ],
      flows: [{ from: "Start", to: "Split" }, { from: "Split", to: "Data" }, { from: "Split", to: "Tax" }, { from: "Split", to: "Training" },
        { from: "Data", to: "Join" }, { from: "Tax", to: "Join" }, { from: "Training", to: "Join" }, { from: "Join", to: "GoNoGo", side: true }, { from: "GoNoGo", to: "Decision" },
        { from: "Decision", to: "Cutover", name: "Go", when: 'steps.GoNoGo.outcome == "go"', side: true }, { from: "Decision", to: "Fix", name: "No-go", default: true }, { from: "Fix", to: "GoNoGo" },
        { from: "Cutover", to: "Hypercare" }, { from: "Hypercare", to: "Close" }, { from: "Close", to: "Tell" }, { from: "Tell", to: "End" }],
    }),
  },
};

const pick = (locale: FlowLocale): Tr => { const i = Math.max(0, FLOW_LOCALES.indexOf(locale)); return (t) => t[i]!; };

export function listTemplates(locale: FlowLocale) {
  const t = pick(locale);
  return TEMPLATE_KEYS.map((key) => ({ key, kind: TEMPLATES[key].kind ?? ("automation" as FlowKind), name: t(TEMPLATES[key].name), description: t(TEMPLATES[key].description), xml: templateXml(key, locale) }));
}
export function templateXml(key: TemplateKey, locale: FlowLocale): string {
  const t = pick(locale);
  return buildBpmn({ id: `axion_${key}`, name: t(TEMPLATES[key].name), ...TEMPLATES[key].build(t) });
}
