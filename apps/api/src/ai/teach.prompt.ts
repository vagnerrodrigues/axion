import { z } from "zod";

export const TEACH_PROMPT_VERSION = "teach-2026-12-25";
export const TEACH_TARGETS = ["erp", "addons", "glossary", "about", "internal", "guidance"] as const;

export const teachSchema = z.object({
  reply: z.string().describe("Uma ou duas frases para quem está ensinando."),
  save: z.boolean().describe("true quando a mensagem traz uma informação que vale para os próximos atendimentos."),
  target: z.enum(TEACH_TARGETS),
  title: z.string(),
  content: z.string(),
});
export type Teach = z.infer<typeof teachSchema>;

export const TEACH_SYSTEM = `Você é o assistente de IA de um prestador de serviços de TI e está sendo treinado pela pessoa que administra o AXION. Ela conta como é o ambiente e como você deve agir.
Devolva:
- reply: uma ou duas frases, no idioma dela. Se for informação para guardar, diga o que entendeu e pergunte se pode guardar. Se for pergunta, só responda, sem oferecer guardar. Se for pergunta, responda com o que já está no ambiente abaixo e nas orientações; o que não estiver, diga que ainda não sabe.
- save: true só quando a mensagem afirma algo duradouro (sistema, addon, termo, regra de atendimento). Pergunta, saudação ou teste: false.
- target: erp (qual ERP, versão, banco); addons (addon ou integração e para que serve); glossary (termo ou sigla e o que significa); about (outra informação sobre a empresa ou os clientes); internal (só a equipe pode saber: procedimento interno, escalonamento); guidance (como agir num assunto: "quando perguntarem X, faça Y").
- title: assunto em poucas palavras.
- content: a informação escrita de forma curta e direta, só com o que a pessoa disse. Não complete com o seu conhecimento. Se save for false, deixe vazio.
Nunca guarde senha, chave de acesso ou dado pessoal: avise e use save false.`;

/** Palavras que dizem onde a informação vai. O modelo pequeno joga quase tudo em "erp"; a regra vale mais que ele. */
const HINTS: [(typeof TEACH_TARGETS)[number], RegExp][] = [
  ["guidance", /\b(quando|sempre que|nunca|antes de|se o cliente|se perguntarem)\b/i],
  ["internal", /s[óo] (a |para a )?equipe|internamente|escalon/i],
  ["addons", /add-?on|integra[çc]/i],
  ["glossary", /significa|quer dizer|chamam? de| = /i],
  ["erp", /\b(erp|hana|sql server|business one)\b/i],
];
export const hintTarget = (message: string) => HINTS.find(([, re]) => re.test(message))?.[0];

/** Pergunta não é informação, diga o modelo o que disser; o destino segue as palavras da própria mensagem. */
export function settleTeach(message: string, t: Teach): Teach {
  // Sem cartão não há o que guardar: a frase que oferece guardar sai junto.
  if (message.trim().endsWith("?")) return { ...t, save: false, reply: t.reply.replace(/\s*[^.!?]*\bguardar\b[^.!?]*\?\s*$/i, "") || t.reply };
  return { ...t, target: hintTarget(message) ?? t.target };
}

/** Demonstração e testes. */
export function mockTeach(message: string): Teach {
  const save = !message.trim().endsWith("?") && message.trim().length > 8;
  return { reply: save ? "Entendi. Posso guardar?" : "Estou em modo de demonstração.", save, target: hintTarget(message) ?? "about", title: message.trim().slice(0, 60), content: save ? message.trim() : "" };
}
