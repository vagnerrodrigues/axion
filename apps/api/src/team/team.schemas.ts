import { z } from "zod";
import { TYPES } from "../desk/tickets.schemas.js";
import { AVATAR_THEMES } from "../common/avatar-themes.js";

export const ROLES = ["admin", "manager", "coordinator", "technician", "requester"] as const;

export const inviteSchema = z.object({ email: z.email().max(254), role: z.enum(ROLES) });
export const updateMemberSchema = z.object({ role: z.enum(ROLES).optional(), active: z.boolean().optional() });
export const teamSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).nullable().optional(),
  memberIds: z.array(z.uuid()).max(500).optional(),
  leadIds: z.array(z.uuid()).max(50).optional(),
});
export const categorySchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).nullable().optional(),
  parentId: z.uuid().nullable().optional(),
  defaultTeamId: z.uuid().nullable().optional(),
  defaultPriority: z.enum(["critical", "high", "medium", "low"]).nullable().optional(),
  active: z.boolean().optional(),
});
export const ticketTypeSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(300).nullable().optional(),
  baseType: z.enum(TYPES),
  portal: z.boolean().default(true),
  active: z.boolean().default(true),
});
/** Palavra ou nome, sem pontuação que pareça instrução: o texto vai para o serviço de voz. */
const spoken = (max: number) => z.string().trim().min(1).max(max).regex(/^[\p{L}\p{M}\p{N} .'&+-]+$/u);
export const tenantSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  defaultLocale: z.enum(["pt-BR", "en", "es"]).optional(),
  timezone: z.string().min(1).max(64).refine((tz) => { try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; } }).optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  aiTriageMode: z.enum(["off", "suggest", "auto_category"]).optional(),
  // Perguntas à IA por cliente do portal em 24 h; null = sem limite.
  voicePronunciations: z.array(z.object({ from: spoken(40), to: spoken(60) })).max(50).optional(),
  aiPortalDailyRuns: z.number().int().min(1).max(100000).nullable().optional(),
  assistantAvatar: z.enum(AVATAR_THEMES).nullable().optional(),
  // Só nome: entra no contexto do modelo, então nada de pontuação que pareça instrução.
  assistantName: z.string().trim().max(40).regex(/^(\p{L}[\p{L}\p{M} '-]*)?$/u).transform((v) => v || null).nullable().optional(),
});

export type Invite = z.infer<typeof inviteSchema>;
export type UpdateMember = z.infer<typeof updateMemberSchema>;
export type TeamInput = z.infer<typeof teamSchema>;
export type CategoryInput = z.infer<typeof categorySchema>;
export type TicketTypeInput = z.infer<typeof ticketTypeSchema>;
export type TenantInput = z.infer<typeof tenantSchema>;
