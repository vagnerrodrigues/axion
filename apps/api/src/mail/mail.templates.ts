export interface MentionData { actor: string; ticketId: string; ticketNumber: number; subject: string; internal: boolean; excerpt: string }

const TEXT = {
  "pt-BR": {
    one: (a: string, n: number) => `${a} citou você no chamado #${n}`,
    many: (n: number) => `Você foi citado ${n} vezes no AXION`,
    hello: (name: string) => `Olá, ${name}.`,
    where: (a: string, n: number, internal: boolean) => `${a} citou você ${internal ? "em uma nota interna" : "em uma resposta"} do chamado #${n}`,
    open: "Abrir chamado",
    footer: "Você recebeu este e-mail porque foi citado com @ no AXION.",
    test: "Teste de e-mail do AXION: se você recebeu, o envio está funcionando.",
  },
  en: {
    one: (a: string, n: number) => `${a} mentioned you on ticket #${n}`,
    many: (n: number) => `You were mentioned ${n} times in AXION`,
    hello: (name: string) => `Hi ${name},`,
    where: (a: string, n: number, internal: boolean) => `${a} mentioned you in ${internal ? "an internal note" : "a reply"} on ticket #${n}`,
    open: "Open ticket",
    footer: "You got this e-mail because you were @mentioned in AXION.",
    test: "AXION e-mail test: if you received this, sending works.",
  },
  es: {
    one: (a: string, n: number) => `${a} te mencionó en el ticket #${n}`,
    many: (n: number) => `Te mencionaron ${n} veces en AXION`,
    hello: (name: string) => `Hola, ${name}.`,
    where: (a: string, n: number, internal: boolean) => `${a} te mencionó en ${internal ? "una nota interna" : "una respuesta"} del ticket #${n}`,
    open: "Abrir ticket",
    footer: "Recibiste este correo porque te mencionaron con @ en AXION.",
    test: "Prueba de correo de AXION: si lo recibiste, el envío funciona.",
  },
};

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
export const testText = (locale: string) => (TEXT[locale as keyof typeof TEXT] ?? TEXT["pt-BR"]).test;

/** Texto e HTML comuns aos e-mails: saudação, um bloco por novidade e o rodapé. */
function body(hello: string, blocks: { title: string; ticket: string; excerpt: string; url: string }[], open: string, footer: string) {
  const text = [hello, ...blocks.map((b) => [`${b.title}: ${b.ticket}`, b.excerpt && `"${b.excerpt}"`, `${open}: ${b.url}`].filter(Boolean).join("\n")), footer].join("\n\n");
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2430;max-width:560px">
<p>${esc(hello)}</p>${blocks.map((b) => `
<div style="border-left:3px solid #f97316;padding:4px 0 4px 12px;margin:16px 0">
<p style="margin:0"><b>${esc(b.title)}</b><br>${esc(b.ticket)}</p>${b.excerpt ? `
<p style="margin:8px 0;color:#555;white-space:pre-line">${esc(b.excerpt)}</p>` : ""}
<p style="margin:8px 0 0"><a href="${esc(b.url)}">${esc(open)}</a></p>
</div>`).join("")}
<p style="color:#888;font-size:12px">${esc(footer)}</p></div>`;
  return { text, html };
}

/** Um e-mail para uma ou várias citações da mesma pessoa. */
export function mentionEmail(locale: string, name: string, items: MentionData[], baseUrl: string) {
  const key = (locale in TEXT ? locale : "pt-BR") as keyof typeof TEXT;
  const t = TEXT[key];
  const subject = oneLine(items.length === 1 ? t.one(items[0]!.actor, items[0]!.ticketNumber) : t.many(items.length)).slice(0, 200);
  const blocks = items.map((i) => ({
    title: t.where(i.actor, i.ticketNumber, i.internal), ticket: oneLine(i.subject), excerpt: i.excerpt,
    url: `${baseUrl}/${key}/tickets/${i.ticketId}`,
  }));
  return { subject, ...body(t.hello(name), blocks, t.open, t.footer) };
}

export interface RequesterData { type: "opened" | "reply" | "status"; ticketId: string; ticketNumber: number; subject: string; status?: string; excerpt: string }

const REQUESTER = {
  "pt-BR": {
    opened: (n: number) => `Chamado #${n} aberto em seu nome`, reply: (n: number) => `Nova resposta no chamado #${n}`,
    status: (n: number, s: string) => `Chamado #${n}: ${s}`, many: (n: number) => `${n} novidades nos seus chamados`,
    footer: "Você recebeu este e-mail porque ligou os avisos por e-mail nas configurações do portal. É lá que se desliga.",
    states: { new: "recebido", open: "em atendimento", pending_customer: "aguardando você", pending_vendor: "aguardando fornecedor", on_hold: "em espera", resolved: "resolvido", closed: "encerrado", cancelled: "cancelado" },
  },
  en: {
    opened: (n: number) => `Ticket #${n} opened on your behalf`, reply: (n: number) => `New reply on ticket #${n}`,
    status: (n: number, s: string) => `Ticket #${n}: ${s}`, many: (n: number) => `${n} updates on your tickets`,
    footer: "You got this e-mail because you turned on e-mail notices in the portal settings. You can turn them off there.",
    states: { new: "received", open: "being handled", pending_customer: "waiting for you", pending_vendor: "waiting for a supplier", on_hold: "on hold", resolved: "resolved", closed: "closed", cancelled: "cancelled" },
  },
  es: {
    opened: (n: number) => `Ticket #${n} abierto en tu nombre`, reply: (n: number) => `Nueva respuesta en el ticket #${n}`,
    status: (n: number, s: string) => `Ticket #${n}: ${s}`, many: (n: number) => `${n} novedades en tus tickets`,
    footer: "Recibiste este correo porque activaste los avisos por correo en la configuración del portal. Allí puedes desactivarlos.",
    states: { new: "recibido", open: "en atención", pending_customer: "esperándote", pending_vendor: "esperando al proveedor", on_hold: "en espera", resolved: "resuelto", closed: "cerrado", cancelled: "cancelado" },
  },
};

/** Avisos do solicitante: um e-mail para uma ou várias novidades. */
export function requesterEmail(locale: string, name: string, items: RequesterData[], baseUrl: string) {
  const key = (locale in REQUESTER ? locale : "pt-BR") as keyof typeof REQUESTER;
  const t = REQUESTER[key];
  const title = (i: RequesterData) => (i.type === "status" ? t.status(i.ticketNumber, (t.states as Record<string, string>)[i.status ?? ""] ?? i.status ?? "") : t[i.type](i.ticketNumber));
  const subject = oneLine(items.length === 1 ? title(items[0]!) : t.many(items.length)).slice(0, 200);
  const blocks = items.map((i) => ({ title: title(i), ticket: oneLine(i.subject), excerpt: i.excerpt, url: `${baseUrl}/${key}/portal/tickets/${i.ticketId}` }));
  return { subject, ...body(TEXT[key].hello(name), blocks, TEXT[key].open, t.footer) };
}
