import { z } from "zod";

export const LOCALES = ["pt-BR", "en", "es"] as const;

export const signupSchema = z.object({
  tenantName: z.string().trim().min(2).max(120),
  name: z.string().trim().min(2).max(120),
  email: z.email().max(254),
  password: z.string().min(12).max(256),
  locale: z.enum(LOCALES).default("pt-BR"),
});

export const discoverSchema = z.object({ email: z.email().max(254) });

export const loginSchema = z.object({
  email: z.email().max(254),
  password: z.string().min(1).max(256),
});

export const selectTenantSchema = z.object({ tenantId: z.uuid() });

export type SignupInput = z.infer<typeof signupSchema>;
export type LoginInput = z.infer<typeof loginSchema>;

export const acceptInvitationSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  password: z.string().min(1).max(256),
  code: z.string().trim().min(6).max(32).optional(),
  locale: z.enum(LOCALES).default("pt-BR"),
});

export const profileSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  locale: z.enum(LOCALES).optional(),
  timezone: z.string().min(1).max(64).refine((tz) => { try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; } }).optional(),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(256),
  newPassword: z.string().min(12).max(256),
});

export type AcceptInvitationInput = z.infer<typeof acceptInvitationSchema>;
export type ProfileInput = z.infer<typeof profileSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

export const mfaCodeSchema = z.object({ code: z.string().trim().min(6).max(32) });
export const mfaSetupSchema = z.object({ password: z.string().min(1).max(256) });
export const mfaDisableSchema = z.object({ password: z.string().min(1).max(256), code: z.string().trim().min(6).max(32) });
export type MfaCodeInput = z.infer<typeof mfaCodeSchema>;
export type MfaSetupInput = z.infer<typeof mfaSetupSchema>;
export type MfaDisableInput = z.infer<typeof mfaDisableSchema>;

export const passwordResetRequestSchema = z.object({ email: z.email().max(320).transform((e) => e.toLowerCase()) });
export const passwordResetSchema = z.object({ newPassword: z.string().min(12).max(256) });
