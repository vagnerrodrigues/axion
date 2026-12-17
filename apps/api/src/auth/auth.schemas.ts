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
