/** Catálogo dos e-mails da plataforma: texto padrão por idioma e a montagem a partir do template (ADR-049). */
export const MAIL_EVENTS = [
  "invitation", "password_reset", "ticket_new_team", "mention", "ticket_opened", "ticket_reply", "ticket_status", "survey_csat", "survey_nps", "sign_invite", "sign_code", "sign_done",
] as const;
export type MailEvent = (typeof MAIL_EVENTS)[number];
export const MAIL_LOCALES = ["pt-BR", "en", "es"] as const;
export type MailLocale = (typeof MAIL_LOCALES)[number];
export const mailLocale = (l: string | null | undefined): MailLocale => (MAIL_LOCALES.includes(l as MailLocale) ? (l as MailLocale) : "pt-BR");

/** `required`: sem ela o e-mail não serve para nada. `optional`: a organização pode desligar o envio. */
export const CATALOG: Record<MailEvent, { variables: string[]; required: string[]; optional: boolean }> = {
  invitation: { variables: ["organization", "email", "role", "link", "expires"], required: ["link"], optional: false },
  password_reset: { variables: ["name", "organization", "link", "expires"], required: ["link"], optional: false },
  ticket_new_team: { variables: ["name", "organization", "number", "subject", "client", "priority", "excerpt", "link"], required: [], optional: true },
  mention: { variables: ["name", "organization", "actor", "where", "number", "subject", "excerpt", "link"], required: [], optional: true },
  ticket_opened: { variables: ["name", "organization", "number", "subject", "excerpt", "link"], required: [], optional: true },
  ticket_reply: { variables: ["name", "organization", "number", "subject", "excerpt", "link"], required: [], optional: true },
  ticket_status: { variables: ["name", "organization", "number", "subject", "status", "link"], required: [], optional: true },
  survey_csat: { variables: ["name", "organization", "number", "subject", "link", "expires"], required: ["link"], optional: true },
  survey_nps: { variables: ["name", "organization", "link", "expires"], required: ["link"], optional: true },
  sign_invite: { variables: ["name", "organization", "sender", "title", "message", "link", "expires"], required: ["link"], optional: false },
  sign_code: { variables: ["name", "organization", "title", "code"], required: ["code"], optional: false },
  sign_done: { variables: ["name", "organization", "title"], required: [], optional: true },
};

type Text = { subject: string; body: string; action: string };
const t = (subject: string, action: string, ...lines: string[]): Text => ({ subject, action, body: lines.join("\n") });

export const DEFAULTS: Record<MailLocale, Record<MailEvent, Text>> = {
  "pt-BR": {
    invitation: t("Convite para o AXION de {{organization}}", "Aceitar convite",
      "Olá.", "", "Você foi convidado para o AXION de {{organization}} como {{role}}.", "Crie o seu acesso pelo link abaixo. Ele vale até {{expires}}.", "", "{{link}}", "", "Se você não esperava este convite, ignore este e-mail."),
    password_reset: t("Redefinição de senha do AXION", "Criar nova senha",
      "Olá, {{name}}.", "", "Recebemos um pedido para redefinir a sua senha.", "O link abaixo vale uma vez, até {{expires}}.", "", "{{link}}", "", "Se não foi você, ignore este e-mail: a senha continua a mesma."),
    ticket_new_team: t("Novo chamado #{{number}}: {{subject}}", "Abrir chamado",
      "Olá, {{name}}.", "", "Novo chamado #{{number}}: {{subject}}", "Cliente: {{client}}", "Prioridade: {{priority}}", "", "{{excerpt}}", "", "{{link}}"),
    mention: t("{{actor}} citou você no chamado #{{number}}", "Abrir chamado",
      "Olá, {{name}}.", "", "{{actor}} citou você {{where}} do chamado #{{number}}: {{subject}}", "", "\"{{excerpt}}\"", "", "{{link}}"),
    ticket_opened: t("Chamado #{{number}} aberto em seu nome", "Ver chamado",
      "Olá, {{name}}.", "", "Abrimos o chamado #{{number}} em seu nome: {{subject}}", "", "{{link}}", "", "{{organization}}"),
    ticket_reply: t("Nova resposta no chamado #{{number}}", "Ver chamado",
      "Olá, {{name}}.", "", "Há uma nova resposta no chamado #{{number}}: {{subject}}", "", "\"{{excerpt}}\"", "", "{{link}}", "", "{{organization}}"),
    ticket_status: t("Chamado #{{number}}: {{status}}", "Ver chamado",
      "Olá, {{name}}.", "", "O chamado #{{number}} ({{subject}}) agora está: {{status}}.", "", "{{link}}", "", "{{organization}}"),
    survey_csat: t("Como foi o atendimento do chamado #{{number}}?", "Avaliar atendimento",
      "Olá, {{name}}.", "", "O chamado #{{number}} ({{subject}}) foi concluído.", "Conta para a gente como foi? Leva menos de um minuto.", "", "{{link}}", "", "O link vale até {{expires}}.", "{{organization}}"),
    survey_nps: t("De 0 a 10, quanto você recomendaria {{organization}}?", "Responder",
      "Olá, {{name}}.", "", "Queremos saber como está a sua experiência com {{organization}}.", "É uma pergunta só.", "", "{{link}}", "", "O link vale até {{expires}}."),
    sign_invite: t("{{organization}} pediu a sua assinatura: {{title}}", "Ver e assinar",
      "Olá, {{name}}.", "", "{{organization}} enviou o documento \"{{title}}\" para a sua assinatura.", "Enviado por {{sender}}.", "{{message}}", "", "{{link}}", "", "Prazo: {{expires}}.", "O link é pessoal: não encaminhe."),
    sign_code: t("Seu código para assinar: {{code}}", "Assinar",
      "Olá, {{name}}.", "", "Use o código {{code}} para assinar \"{{title}}\".", "Ele vale por 10 minutos.", "", "Se você não pediu este código, ignore este e-mail."),
    sign_done: t("Documento assinado: {{title}}", "Abrir",
      "Olá, {{name}}.", "", "Todas as assinaturas de \"{{title}}\" foram concluídas.", "A versão assinada segue em anexo.", "", "{{organization}}"),
  },
  en: {
    invitation: t("Invitation to {{organization}} on AXION", "Accept invitation",
      "Hi,", "", "You were invited to {{organization}} on AXION as {{role}}.", "Create your access with the link below. It is valid until {{expires}}.", "", "{{link}}", "", "If you weren't expecting this, ignore this e-mail."),
    password_reset: t("Reset your AXION password", "Set a new password",
      "Hi {{name}},", "", "We got a request to reset your password.", "The link below works once, until {{expires}}.", "", "{{link}}", "", "If it wasn't you, ignore this e-mail: your password stays the same."),
    ticket_new_team: t("New ticket #{{number}}: {{subject}}", "Open ticket",
      "Hi {{name}},", "", "New ticket #{{number}}: {{subject}}", "Client: {{client}}", "Priority: {{priority}}", "", "{{excerpt}}", "", "{{link}}"),
    mention: t("{{actor}} mentioned you on ticket #{{number}}", "Open ticket",
      "Hi {{name}},", "", "{{actor}} mentioned you {{where}} on ticket #{{number}}: {{subject}}", "", "\"{{excerpt}}\"", "", "{{link}}"),
    ticket_opened: t("Ticket #{{number}} opened on your behalf", "View ticket",
      "Hi {{name}},", "", "We opened ticket #{{number}} on your behalf: {{subject}}", "", "{{link}}", "", "{{organization}}"),
    ticket_reply: t("New reply on ticket #{{number}}", "View ticket",
      "Hi {{name}},", "", "There is a new reply on ticket #{{number}}: {{subject}}", "", "\"{{excerpt}}\"", "", "{{link}}", "", "{{organization}}"),
    ticket_status: t("Ticket #{{number}}: {{status}}", "View ticket",
      "Hi {{name}},", "", "Ticket #{{number}} ({{subject}}) is now: {{status}}.", "", "{{link}}", "", "{{organization}}"),
    survey_csat: t("How was the support on ticket #{{number}}?", "Rate the support",
      "Hi {{name}},", "", "Ticket #{{number}} ({{subject}}) was completed.", "How did it go? It takes less than a minute.", "", "{{link}}", "", "The link is valid until {{expires}}.", "{{organization}}"),
    survey_nps: t("From 0 to 10, how likely are you to recommend {{organization}}?", "Answer",
      "Hi {{name}},", "", "We'd like to know how your experience with {{organization}} is going.", "It's a single question.", "", "{{link}}", "", "The link is valid until {{expires}}."),
    sign_invite: t("{{organization}} asked for your signature: {{title}}", "Review and sign",
      "Hi {{name}},", "", "{{organization}} sent you \"{{title}}\" to sign.", "Sent by {{sender}}.", "{{message}}", "", "{{link}}", "", "Deadline: {{expires}}.", "This link is personal: please don't forward it."),
    sign_code: t("Your signing code: {{code}}", "Sign",
      "Hi {{name}},", "", "Use the code {{code}} to sign \"{{title}}\".", "It is valid for 10 minutes.", "", "If you didn't ask for it, ignore this e-mail."),
    sign_done: t("Signed document: {{title}}", "Open",
      "Hi {{name}},", "", "Everyone has signed \"{{title}}\".", "The signed copy is attached.", "", "{{organization}}"),
  },
  es: {
    invitation: t("Invitación al AXION de {{organization}}", "Aceptar invitación",
      "Hola.", "", "Te invitaron al AXION de {{organization}} como {{role}}.", "Crea tu acceso con el enlace de abajo. Vale hasta {{expires}}.", "", "{{link}}", "", "Si no esperabas esta invitación, ignora este correo."),
    password_reset: t("Restablecer tu contraseña de AXION", "Crear nueva contraseña",
      "Hola, {{name}}.", "", "Recibimos un pedido para restablecer tu contraseña.", "El enlace de abajo sirve una vez, hasta {{expires}}.", "", "{{link}}", "", "Si no fuiste tú, ignora este correo: tu contraseña no cambia."),
    ticket_new_team: t("Nuevo ticket #{{number}}: {{subject}}", "Abrir ticket",
      "Hola, {{name}}.", "", "Nuevo ticket #{{number}}: {{subject}}", "Cliente: {{client}}", "Prioridad: {{priority}}", "", "{{excerpt}}", "", "{{link}}"),
    mention: t("{{actor}} te mencionó en el ticket #{{number}}", "Abrir ticket",
      "Hola, {{name}}.", "", "{{actor}} te mencionó {{where}} del ticket #{{number}}: {{subject}}", "", "\"{{excerpt}}\"", "", "{{link}}"),
    ticket_opened: t("Ticket #{{number}} abierto en tu nombre", "Ver ticket",
      "Hola, {{name}}.", "", "Abrimos el ticket #{{number}} en tu nombre: {{subject}}", "", "{{link}}", "", "{{organization}}"),
    ticket_reply: t("Nueva respuesta en el ticket #{{number}}", "Ver ticket",
      "Hola, {{name}}.", "", "Hay una nueva respuesta en el ticket #{{number}}: {{subject}}", "", "\"{{excerpt}}\"", "", "{{link}}", "", "{{organization}}"),
    ticket_status: t("Ticket #{{number}}: {{status}}", "Ver ticket",
      "Hola, {{name}}.", "", "El ticket #{{number}} ({{subject}}) ahora está: {{status}}.", "", "{{link}}", "", "{{organization}}"),
    survey_csat: t("¿Qué tal la atención del ticket #{{number}}?", "Valorar la atención",
      "Hola, {{name}}.", "", "El ticket #{{number}} ({{subject}}) se completó.", "¿Qué tal fue? Toma menos de un minuto.", "", "{{link}}", "", "El enlace vale hasta {{expires}}.", "{{organization}}"),
    survey_nps: t("De 0 a 10, ¿cuánto recomendarías {{organization}}?", "Responder",
      "Hola, {{name}}.", "", "Queremos saber cómo va tu experiencia con {{organization}}.", "Es una sola pregunta.", "", "{{link}}", "", "El enlace vale hasta {{expires}}."),
    sign_invite: t("{{organization}} pidió tu firma: {{title}}", "Ver y firmar",
      "Hola, {{name}}.", "", "{{organization}} te envió \"{{title}}\" para firmar.", "Enviado por {{sender}}.", "{{message}}", "", "{{link}}", "", "Plazo: {{expires}}.", "El enlace es personal: no lo reenvíes."),
    sign_code: t("Tu código para firmar: {{code}}", "Firmar",
      "Hola, {{name}}.", "", "Usa el código {{code}} para firmar \"{{title}}\".", "Vale por 10 minutos.", "", "Si no lo pediste, ignora este correo."),
    sign_done: t("Documento firmado: {{title}}", "Abrir",
      "Hola, {{name}}.", "", "Todos firmaron \"{{title}}\".", "La versión firmada va adjunta.", "", "{{organization}}"),
  },
};

/** Palavras que entram nas variáveis, no idioma de quem recebe. */
export const WORDS = {
  "pt-BR": {
    status: { new: "recebido", open: "em atendimento", pending_customer: "aguardando você", pending_vendor: "aguardando fornecedor", on_hold: "em espera", resolved: "resolvido", closed: "encerrado", cancelled: "cancelado" },
    priority: { critical: "crítica", high: "alta", medium: "média", low: "baixa" },
    role: { admin: "administrador", manager: "gestor", coordinator: "coordenador", technician: "técnico", requester: "cliente (portal)" },
    internal: "em uma nota interna", reply: "em uma resposta",
    many: { mention: (n: number) => `Você foi citado ${n} vezes no AXION`, portal: (n: number) => `${n} novidades nos seus chamados`, team: (n: number) => `${n} chamados novos` },
    test: "Teste de e-mail do AXION: se você recebeu, o envio está funcionando.",
  },
  en: {
    status: { new: "received", open: "being handled", pending_customer: "waiting for you", pending_vendor: "waiting for a supplier", on_hold: "on hold", resolved: "resolved", closed: "closed", cancelled: "cancelled" },
    priority: { critical: "critical", high: "high", medium: "medium", low: "low" },
    role: { admin: "administrator", manager: "manager", coordinator: "coordinator", technician: "technician", requester: "client (portal)" },
    internal: "in an internal note", reply: "in a reply",
    many: { mention: (n: number) => `You were mentioned ${n} times in AXION`, portal: (n: number) => `${n} updates on your tickets`, team: (n: number) => `${n} new tickets` },
    test: "AXION e-mail test: if you received this, sending works.",
  },
  es: {
    status: { new: "recibido", open: "en atención", pending_customer: "esperándote", pending_vendor: "esperando al proveedor", on_hold: "en espera", resolved: "resuelto", closed: "cerrado", cancelled: "cancelado" },
    priority: { critical: "crítica", high: "alta", medium: "media", low: "baja" },
    role: { admin: "administrador", manager: "gestor", coordinator: "coordinador", technician: "técnico", requester: "cliente (portal)" },
    internal: "en una nota interna", reply: "en una respuesta",
    many: { mention: (n: number) => `Te mencionaron ${n} veces en AXION`, portal: (n: number) => `${n} novedades en tus tickets`, team: (n: number) => `${n} tickets nuevos` },
    test: "Prueba de correo de AXION: si lo recibiste, el envío funciona.",
  },
};
export const testText = (locale: string) => WORDS[mailLocale(locale)].test;

const VARIABLE = /\{\{\s*([a-z_]+)\s*\}\}/g;
export const variablesIn = (text: string) => [...text.matchAll(VARIABLE)].map((m) => m[1]!);
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const linkify = (escaped: string) => escaped.replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}">${u}</a>`);

/**
 * Troca as variáveis. Uma linha cujas variáveis estão todas vazias some (ex.: trecho desligado, contato sem portal).
 * Só a linha "{{link}}" vira botão. O conteúdo das variáveis nunca é interpretado como HTML nem como variável.
 */
export function render(tpl: { subject: string; body: string }, vars: Record<string, string>, action: string) {
  const fill = (s: string) => s.replace(VARIABLE, (_, k: string) => vars[k] ?? "");
  const text: string[] = [];
  const html: string[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) html.push(`<p style="margin:0 0 12px;white-space:pre-line">${linkify(esc(para.join("\n")))}</p>`);
    para = [];
  };
  for (const raw of tpl.body.replace(/\r/g, "").split("\n")) {
    const used = variablesIn(raw);
    if (used.length && used.every((k) => !vars[k])) continue;
    if (raw.trim() === "{{link}}" && vars.link) {
      flush();
      html.push(`<p style="margin:16px 0"><a href="${esc(vars.link)}" style="display:inline-block;background:#f97316;color:#111;text-decoration:none;font-weight:bold;padding:10px 18px;border-radius:8px">${esc(action)}</a></p>`);
      text.push(`${action}: ${vars.link}`);
      continue;
    }
    const line = fill(raw);
    if (line.trim()) para.push(line);
    else flush();
    if (line.trim() || (text.length && text.at(-1) !== "")) text.push(line);
  }
  flush();
  return { subject: oneLine(fill(tpl.subject)).slice(0, 200), text: text.join("\n").trim(), html: html.join("\n") };
}

/** Moldura do e-mail em HTML; vários blocos viram um e-mail só. */
export function frame(blocks: string[]) {
  return `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;color:#1f2430;max-width:560px;border-top:3px solid #f97316;padding-top:16px">
${blocks.join('\n<hr style="border:0;border-top:1px solid #e5e7eb;margin:20px 0">\n')}</div>`;
}
