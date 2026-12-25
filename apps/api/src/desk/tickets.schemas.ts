import { z } from "zod";

export const PRIORITIES = ["critical", "high", "medium", "low"] as const;
export const STATUSES = ["new", "open", "pending_customer", "pending_vendor", "on_hold", "resolved", "closed", "cancelled"] as const;
export const TYPES = ["incident", "service_request", "problem", "change", "question"] as const;

export const createTicketSchema = z.object({
  subject: z.string().trim().min(1).max(300),
  description: z.string().max(50_000).optional(),
  type: z.enum(TYPES).default("incident"),
  /** Tipo cadastrado pela organização; quando vem, define o `type`. */
  typeId: z.uuid().optional(),
  priority: z.enum(PRIORITIES).default("medium"),
  channel: z.enum(["portal", "email", "phone", "chat", "whatsapp", "api"]).default("portal"),
  clientOrgId: z.uuid().optional(),
  contactId: z.uuid().optional(),
  contractId: z.uuid().optional(),
  categoryId: z.uuid().optional(),
  teamId: z.uuid().optional(),
  assigneeId: z.uuid().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
});

export const updateTicketSchema = z.object({
  version: z.number().int().positive(),
  subject: z.string().trim().min(1).max(300).optional(),
  status: z.enum(STATUSES).optional(),
  priority: z.enum(PRIORITIES).optional(),
  type: z.enum(TYPES).optional(),
  typeId: z.uuid().optional(),
  assigneeId: z.uuid().nullable().optional(),
  teamId: z.uuid().nullable().optional(),
  categoryId: z.uuid().nullable().optional(),
  contractId: z.uuid().nullable().optional(),
  /** Pessoa solicitante; a empresa do chamado passa a ser a dela. */
  contactId: z.uuid().nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
});

export const listTicketsSchema = z.object({
  status: z.union([z.enum(STATUSES), z.literal("active")]).optional(),
  priority: z.enum(PRIORITIES).optional(),
  assignee: z.union([z.literal("me"), z.literal("none"), z.uuid()]).optional(),
  clientId: z.uuid().optional(),
  contactId: z.uuid().optional(),
  contractId: z.uuid().optional(),
  /** pending: só chamados com sugestão da triagem esperando decisão. */
  ai: z.literal("pending").optional(),
  q: z.string().trim().max(200).optional(),
  before: z.iso.datetime().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const createMessageSchema = z.object({
  body: z.string().trim().min(1).max(50_000),
  visibility: z.enum(["public", "internal"]).default("public"),
  /** Anexos já enviados (POST /tickets/:id/attachments) que passam a pertencer a esta mensagem. */
  attachmentIds: z.array(z.uuid()).max(10).optional(),
  /** Quem foi escolhido no menu do "@" (desempata homônimos; só vale se o "@Nome" estiver no texto). */
  mentionIds: z.array(z.uuid()).max(20).optional(),
  /** Horas do trabalho descrito nesta mensagem, gravadas no mesmo envio (descrição = texto da mensagem). */
  timeEntry: z.object({
    minutes: z.number().int().min(1).max(1440),
    workDate: z.iso.date().optional(),
    billable: z.boolean().default(true),
  }).optional(),
});

export const createTimeEntrySchema = z.object({
  minutes: z.number().int().min(1).max(1440),
  workDate: z.iso.date().optional(),
  billable: z.boolean().default(true),
  description: z.string().max(2000).optional(),
});

/** Edição de apontamento: só os campos de trabalho. Custo e valor/hora gravados na criação não mudam. */
export const updateTimeEntrySchema = z.object({
  minutes: z.number().int().min(1).max(1440).optional(),
  workDate: z.iso.date().optional(),
  billable: z.boolean().optional(),
  description: z.string().max(2000).optional(),
}).refine((v) => Object.keys(v).length > 0, { message: "empty" });

export const uploadNameSchema = z.object({ name: z.string().trim().min(1).max(200) });

export type CreateTicket = z.infer<typeof createTicketSchema>;
export type UpdateTicket = z.infer<typeof updateTicketSchema>;
export type ListTickets = z.infer<typeof listTicketsSchema>;
export type CreateMessage = z.infer<typeof createMessageSchema>;
export type CreateTimeEntry = z.infer<typeof createTimeEntrySchema>;
export type UpdateTimeEntry = z.infer<typeof updateTimeEntrySchema>;
