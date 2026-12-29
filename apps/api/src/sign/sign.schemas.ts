import { z } from "zod";

export const uploadSchema = z.object({ name: z.string().trim().min(1).max(200) });

export const sendSchema = z.object({
  title: z.string().trim().min(1).max(200),
  message: z.string().trim().max(2000).optional(),
  sequential: z.boolean().default(false),
  refusable: z.boolean().default(true),
  requireCode: z.boolean().default(false),
  deadlineAt: z.coerce.date().nullish(),
  clientOrgId: z.uuid().nullish(),
  ticketId: z.uuid().nullish(),
  signers: z.array(z.object({
    name: z.string().trim().min(1).max(200),
    email: z.email().max(254).transform((e) => e.toLowerCase()),
    action: z.enum(["sign", "approve", "witness"]).default("sign"),
  })).min(1).max(20).refine((l) => new Set(l.map((s) => s.email)).size === l.length, { message: "duplicate_email" }),
});
export type Send = z.infer<typeof sendSchema>;

export const signSchema = z.object({
  name: z.string().trim().min(3).max(200),
  taxId: z.string().trim().max(20).regex(/^[\d./-]*$/).optional(),
  accept: z.literal(true),
  code: z.string().trim().regex(/^\d{6}$/).optional(),
  signatureType: z.enum(["drawn", "typed"]).optional(),
  /** PNG em data URL (desenhada) ou o nome digitado. */
  signatureData: z.string().max(200_000).optional(),
});
export type Sign = z.infer<typeof signSchema>;

export const refuseSchema = z.object({ reason: z.string().trim().max(1000).default("") });
