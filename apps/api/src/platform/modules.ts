import { ForbiddenException } from "@nestjs/common";
import { eq } from "drizzle-orm";
import { tenants, type Tx } from "@axion/db";

/** Módulos que o operador liga/desliga por organização, com o padrão de quando a chave não existe. */
export const MODULES = {
  ai: true, portal: true, kb: true, flow: true, projects: false, assets: false, itsm: false,
} as const;
export type ModuleKey = keyof typeof MODULES;
export const MODULE_KEYS = Object.keys(MODULES) as ModuleKey[];

export function resolveModules(stored: Record<string, boolean> | null | undefined): Record<ModuleKey, boolean> {
  return Object.fromEntries(MODULE_KEYS.map((k) => [k, typeof stored?.[k] === "boolean" ? stored[k]! : MODULES[k]])) as Record<ModuleKey, boolean>;
}

/** Valores sugeridos por plano (o operador pode ajustar cada organização). null = sem limite. */
export const PLAN_PRESETS = {
  trial: { maxUsers: 5, aiDailyRuns: 50 },
  starter: { maxUsers: 10, aiDailyRuns: 100 },
  pro: { maxUsers: 50, aiDailyRuns: 500 },
  enterprise: { maxUsers: null, aiDailyRuns: null },
} as const;

/** Lê plano, limites e módulos da organização do contexto (RLS: só a própria). */
export async function tenantLimits(tx: Tx, tenantId: string) {
  const [t] = await tx.select({ plan: tenants.plan, trialEndsAt: tenants.trialEndsAt, maxUsers: tenants.maxUsers, aiDailyRuns: tenants.aiDailyRuns, aiPortalDailyRuns: tenants.aiPortalDailyRuns, modules: tenants.modules })
    .from(tenants).where(eq(tenants.id, tenantId)).limit(1);
  return { plan: t?.plan ?? "trial", trialEndsAt: t?.trialEndsAt ?? null, maxUsers: t?.maxUsers ?? null, aiDailyRuns: t?.aiDailyRuns ?? null, aiPortalDailyRuns: t?.aiPortalDailyRuns ?? null, modules: resolveModules(t?.modules) };
}

export async function requireModule(tx: Tx, tenantId: string, key: ModuleKey) {
  if (!(await tenantLimits(tx, tenantId)).modules[key]) throw new ForbiddenException({ code: "module_disabled", module: key });
}

export const trialExpired = (t: { plan: string; trialEndsAt: Date | null }) =>
  t.plan === "trial" && !!t.trialEndsAt && t.trialEndsAt.getTime() < Date.now();
