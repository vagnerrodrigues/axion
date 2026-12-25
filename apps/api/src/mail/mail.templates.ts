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

/** Um e-mail para uma ou várias citações da mesma pessoa. */
export function mentionEmail(locale: string, name: string, items: MentionData[], baseUrl: string) {
  const key = (locale in TEXT ? locale : "pt-BR") as keyof typeof TEXT;
  const t = TEXT[key];
  const subject = oneLine(items.length === 1 ? t.one(items[0]!.actor, items[0]!.ticketNumber) : t.many(items.length)).slice(0, 200);
  const blocks = items.map((i) => ({
    title: t.where(i.actor, i.ticketNumber, i.internal), ticket: oneLine(i.subject), excerpt: i.excerpt,
    url: `${baseUrl}/${key}/tickets/${i.ticketId}`,
  }));
  const text = [t.hello(name), ...blocks.map((b) => [`${b.title}: ${b.ticket}`, b.excerpt && `"${b.excerpt}"`, `${t.open}: ${b.url}`].filter(Boolean).join("\n")), t.footer].join("\n\n");
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2430;max-width:560px">
<p>${esc(t.hello(name))}</p>${blocks.map((b) => `
<div style="border-left:3px solid #f97316;padding:4px 0 4px 12px;margin:16px 0">
<p style="margin:0"><b>${esc(b.title)}</b><br>${esc(b.ticket)}</p>${b.excerpt ? `
<p style="margin:8px 0;color:#555;white-space:pre-line">${esc(b.excerpt)}</p>` : ""}
<p style="margin:8px 0 0"><a href="${esc(b.url)}">${esc(t.open)}</a></p>
</div>`).join("")}
<p style="color:#888;font-size:12px">${esc(t.footer)}</p></div>`;
  return { subject, text, html };
}
