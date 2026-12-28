import { z } from "zod";

const money = z.union([z.number(), z.string().regex(/^\d+(\.\d{1,2})?$/)]).transform(String);
const day = z.iso.date();

export const createClientSchema = z.object({
  name: z.string().trim().min(1).max(200),
  legalName: z.string().trim().max(200).optional(),
  taxId: z.string().trim().max(32).optional(),
  domain: z.string().trim().toLowerCase().max(253).optional(),
  tier: z.string().trim().max(40).optional(),
  externalRef: z.string().trim().max(64).optional(),
  accountManagerId: z.uuid().optional(),
  /** SLA próprio do cliente; sem ele vale o do contrato ou o padrão. */
  slaPolicyId: z.uuid().nullable().optional(),
  notes: z.string().max(5000).optional(),
});
export const updateClientSchema = createClientSchema.partial().extend({ status: z.enum(["active", "inactive"]).optional() });

export const createContactSchema = z.object({
  name: z.string().trim().min(1).max(200),
  email: z.email().max(254).optional(),
  phone: z.string().trim().max(40).optional(),
  jobTitle: z.string().trim().max(120).optional(),
  isVip: z.boolean().optional(),
  locale: z.enum(["pt-BR", "en", "es"]).optional(),
});

export const updateContactSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  email: z.email().max(254).nullable().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  jobTitle: z.string().trim().max(120).nullable().optional(),
  isVip: z.boolean().optional(),
  locale: z.enum(["pt-BR", "en", "es"]).nullable().optional(),
  status: z.enum(["active", "inactive"]).optional(),
  /** Pessoa que mudou de empresa: os chamados antigos ficam com a empresa da época. */
  clientOrgId: z.uuid().optional(),
});
export const listContactsSchema = z.object({
  q: z.string().trim().max(100).optional(),
  clientId: z.uuid().optional(),
  status: z.enum(["active", "inactive", "all"]).default("active"),
});

/** Liga um solicitante que já tem conta, mas não está em nenhuma empresa. */
export const linkRequesterSchema = z.object({ identityId: z.uuid(), clientOrgId: z.uuid() });

export const createContractSchema = z.object({
  clientOrgId: z.uuid(),
  code: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(200),
  type: z.enum(["hours_bank", "fixed_fee", "time_and_materials", "support_plan"]),
  status: z.enum(["draft", "active", "suspended", "ended"]).default("active"),
  startsOn: day,
  endsOn: day.optional(),
  slaPolicyId: z.uuid().optional(),
  billingPeriod: z.enum(["monthly", "quarterly", "yearly", "contract_total"]).default("monthly"),
  hoursIncluded: money.optional(),
  rolloverHours: z.boolean().optional(),
  recurringFee: money.optional(),
  hourlyRate: money.optional(),
  overageRate: money.optional(),
  currency: z.string().length(3).toUpperCase().optional(),
  externalRef: z.string().max(64).optional(),
  notes: z.string().max(5000).optional(),
}).refine((c) => !c.endsOn || c.endsOn >= c.startsOn, { message: "endsOn antes de startsOn", path: ["endsOn"] });
export const updateContractSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  status: z.enum(["draft", "active", "suspended", "ended"]).optional(),
  endsOn: day.nullable().optional(),
  slaPolicyId: z.uuid().nullable().optional(),
  hoursIncluded: money.nullable().optional(),
  recurringFee: money.nullable().optional(),
  hourlyRate: money.nullable().optional(),
  overageRate: money.nullable().optional(),
  notes: z.string().max(5000).nullable().optional(),
});

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/);
export const createSlaPolicySchema = z.object({
  name: z.string().trim().min(1).max(120),
  isDefault: z.boolean().default(false),
  calendar: z.object({
    name: z.string().trim().min(1).max(120),
    timezone: z.string().min(1).max(64),
    hours: z.record(z.enum(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]), z.array(z.tuple([hhmm, hhmm]))),
    holidays: z.array(z.object({ day, name: z.string().max(120) })).default([]),
  }).optional(),
  targets: z.array(z.object({
    priority: z.enum(["critical", "high", "medium", "low"]),
    firstResponseMinutes: z.number().int().positive(),
    resolutionMinutes: z.number().int().positive(),
  })).min(1),
});

/** `calendar` ausente mantém o horário atual; `null` passa a 24x7. */
export const updateSlaPolicySchema = createSlaPolicySchema.extend({
  isDefault: z.literal(true),
  calendar: createSlaPolicySchema.shape.calendar.unwrap().nullable(),
}).partial();

export const standardSlaSchema = z.object({ locale: z.enum(["pt-BR", "en", "es"]).default("pt-BR") });

export type StandardSla = z.infer<typeof standardSlaSchema>;
export type CreateClient = z.infer<typeof createClientSchema>;
export type UpdateClient = z.infer<typeof updateClientSchema>;
export type CreateContact = z.infer<typeof createContactSchema>;
export type CreateContract = z.infer<typeof createContractSchema>;
export type UpdateContract = z.infer<typeof updateContractSchema>;
export type CreateSlaPolicy = z.infer<typeof createSlaPolicySchema>;
export type UpdateSlaPolicy = z.infer<typeof updateSlaPolicySchema>;
export type LinkRequester = z.infer<typeof linkRequesterSchema>;
export type UpdateContact = z.infer<typeof updateContactSchema>;
export type ListContacts = z.infer<typeof listContactsSchema>;
