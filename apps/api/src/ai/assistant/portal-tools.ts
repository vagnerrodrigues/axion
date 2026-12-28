import { Injectable } from "@nestjs/common";
import { z } from "zod";
import type { TenantCtx } from "../../common/tenant.guard.js";
import { OpsService } from "../../ops/ops.js";
import { portalTicketSchema, PortalService } from "../../portal/portal.js";
import { parseStates, SEFAZ_DESCRIPTION, sefazSummary } from "./sefaz.js";
import { PORTAL_TYPES, type Proposal, type Ref, type Locale } from "./assistant.types.js";
import { cut, list } from "./tools.js";
import { makeToolbox, tool, ToolError, type Toolbox, type Tools } from "./toolbox.js";

const RESOLVED_NOTE: Record<Locale, string> = {
  "pt-BR": "O problema foi resolvido.", en: "The problem has been solved.", es: "El problema se resolvió.",
};

/**
 * Tudo que o assistente alcança no portal do cliente. Só chama o PortalService, que já filtra pelos chamados
 * da própria pessoa e pelas mensagens públicas: nenhuma ferramenta da equipe entra aqui.
 */
@Injectable()
export class PortalTools {
  constructor(private readonly portal: PortalService, private readonly ops: OpsService) {}

  toolbox(ctx: TenantCtx, locale: Locale = "pt-BR"): Toolbox {
    return makeToolbox((ref, propose) => this.tools(ctx, locale, ref, propose));
  }

  /** Artigos que respondem à pergunta, com o mesmo alcance da ferramenta: é o que o servidor anexa antes do modelo. */
  knowledge(ctx: TenantCtx, q: string) {
    return this.portal.knowledge(ctx, q);
  }

  /** O que a pessoa pode saber de um chamado dela agora. null = não existe entre os chamados dela. */
  async ticket(ctx: TenantCtx, number: number) {
    const [found] = await this.portal.list(ctx, { number });
    if (!found) return null;
    const t = await this.portal.get(ctx, found.id, { markRead: false });
    const reply = t.messages.findLast((m) => !m.mine);
    return {
      id: t.id, number: t.number, subject: t.subject, status: t.status, priority: t.priority, assignee: t.assignee,
      updatedAt: t.updatedAt, lastReply: reply ? { by: reply.author, at: reply.createdAt, body: cut(reply.body, 600) ?? "" } : null,
    };
  }

  /** Números dos chamados da pessoa ainda em andamento (até 2: basta para saber se há um só). */
  async openNumbers(ctx: TenantCtx) {
    return (await this.portal.list(ctx, { onlyOpen: true })).slice(0, 2).map((t) => t.number);
  }

  private tools(ctx: TenantCtx, locale: Locale, ref: (r: Ref) => void, propose: (p: Proposal) => void): Tools {
    const ticketRef = (t: { id: string; number: number; subject: string }) => ref({ kind: "ticket", id: t.id, key: `#${t.number}`, label: t.subject });
    const find = async (number: number) => {
      const [t] = await this.portal.list(ctx, { number });
      if (!t) throw new ToolError(`ticket #${number} not found among this person's tickets`);
      return t;
    };
    return {
      search_tickets: tool({
        description: "Lista os chamados da própria pessoa, do atualizado mais recentemente para o mais antigo (até 20). A busca q procura todas as palavras no assunto e na descrição: use uma ou duas palavras-chave.",
        schema: z.object({ q: z.string().trim().max(200).optional(), only_open: z.boolean().default(false) }),
        run: async (i) => {
          const rows = await this.portal.list(ctx, { words: i.q?.split(/\s+/).filter(Boolean).slice(0, 8), onlyOpen: i.only_open });
          rows.slice(0, 20).forEach(ticketRef);
          return list(rows, (t) => ({ number: t.number, subject: t.subject, status: t.status, priority: t.priority, created_at: t.createdAt, updated_at: t.updatedAt }));
        },
      }),
      get_ticket: tool({
        description: "Abre um chamado da pessoa com a conversa trocada com a equipe. Informe number, ou id quando a tela atual for /portal/tickets/<id>.",
        schema: z.object({ number: z.number().int().positive().optional(), id: z.uuid().optional() }),
        run: async (i) => {
          if (!i.id && !i.number) throw new ToolError("number or id is required");
          const t = await this.portal.get(ctx, i.id ?? (await find(i.number!)).id, { markRead: false });
          ticketRef(t);
          return {
            number: t.number, subject: t.subject, description: cut(t.description, 4000), status: t.status, priority: t.priority, approval: t.approvalStatus, assignee: t.assignee,
            created_at: t.createdAt, updated_at: t.updatedAt, resolved_at: t.resolvedAt, messages_total: t.messages.length,
            last_messages: t.messages.slice(-20).map((m) => ({ at: m.createdAt, by: m.mine ? "this_person" : "support_team", body: cut(m.body, 1500), files: m.attachments.length ? m.attachments.map((a) => a.fileName) : undefined })),
          };
        },
      }),
      search_knowledge: tool({
        description: "Procura na base de conhecimento artigos liberados para clientes. Busca por sentido e por palavras: descreva o problema numa frase, com programa, tela, código e texto do erro. similarity vai de 0 a 1 (null = achado só pelas palavras); confira se o artigo trata do mesmo problema antes de usar. partial = artigo longo, vieram só os trechos mais próximos.",
        schema: z.object({ q: z.string().trim().min(3).max(300) }),
        run: async (i) => ({ articles: (await this.portal.knowledge(ctx, i.q)).map((a) => ({ title: a.title, body: a.body, partial: a.partial || undefined, similarity: a.similarity, updated_at: a.updatedAt })) }),
      }),
      list_services: tool({
        description: "Serviços do catálogo que a pessoa pode pedir por formulário no portal.",
        schema: z.object({}),
        run: async () => list(await this.portal.catalogItems(ctx), (c) => ({ name: c.name, description: cut(c.description, 300), needs_approval: c.requiresApproval, asks_for: c.fields.map((f) => f.label) }), 50),
      }),
      sefaz_status: tool({
        description: SEFAZ_DESCRIPTION,
        schema: z.object({ ufs: z.string().max(200).optional().describe("Siglas dos estados, ex.: SP,MG. Vazio = todos.") }),
        run: async (i) => sefazSummary(await this.ops.sefaz(ctx, parseStates(i.ufs))),
      }),
      propose_resolve: tool({
        description: "Use quando a pessoa disser que o problema de um chamado dela foi resolvido, ou pedir para fechar, encerrar, concluir ou registrar (nota, observação) que está resolvido. Propõe marcar o chamado como resolvido com essa nota. Nada muda até ela confirmar no cartão.",
        schema: z.object({
          number: z.number().int().positive(),
          note: z.string().trim().max(5000).optional().describe("Como se resolveu, na voz da pessoa. Só o que ela contou."),
        }),
        run: async (i) => {
          const t = await find(i.number);
          ticketRef(t);
          if (t.status === "closed" || t.status === "cancelled") throw new ToolError("this ticket is already closed; nothing to do");
          if (t.status === "resolved") throw new ToolError("this ticket is already marked as resolved; nothing to do");
          propose({ action: "portal.resolve", payload: { ticketId: t.id, number: t.number, subject: t.subject, note: i.note || RESOLVED_NOTE[locale] } });
          return { proposed: true, waiting_for: "human_confirmation", ticket: `#${t.number}`, becomes: "resolved" };
        },
      }),
      propose_ticket: tool({
        description: "Propõe abrir um chamado em nome da pessoa. Nada é criado até ela confirmar no cartão.",
        schema: portalTicketSchema.extend({
          description: z.string().trim().max(10_000).optional().describe("O que aconteceu, desde quando, mensagem de erro, quem é afetado: só o que a pessoa contou, e o que já foi tentado."),
          type: z.enum(PORTAL_TYPES).describe("incident = algo que funcionava e parou ou está com erro; service_request = demanda nova: acesso, instalação, relatório, melhoria, configuração; question = só uma dúvida."),
        }),
        run: async (i) => {
          propose({ action: "portal.create_ticket", payload: { ticket: i, locale } });
          return { proposed: true, waiting_for: "human_confirmation", ticket_number: "ainda não existe: só depois de confirmar; não cite número" };
        },
      }),
      propose_reply: tool({
        description: "Propõe enviar uma mensagem da pessoa à equipe num chamado dela. Chamado resolvido, fechado ou cancelado não recebe mensagem: proponha um chamado novo. Nada é enviado até ela confirmar no cartão.",
        schema: z.object({ number: z.number().int().positive(), body: z.string().trim().min(1).max(10_000).describe("Texto na voz da pessoa.") }),
        run: async (i) => {
          const t = await find(i.number);
          ticketRef(t);
          if (t.status === "resolved" || t.status === "closed" || t.status === "cancelled") throw new ToolError("this ticket is closed (resolved or cancelled) and cannot receive messages; propose a new ticket instead");
          propose({ action: "portal.reply", payload: { ticketId: t.id, number: t.number, subject: t.subject, message: { body: i.body } } });
          return { proposed: true, waiting_for: "human_confirmation", ticket: `#${t.number}` };
        },
      }),
    };
  }
}
