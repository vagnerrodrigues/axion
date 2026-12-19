import { businessCalendars, calendarHolidays, slaPolicies, slaTargets, type Tx } from "@axion/db";
import { eq } from "drizzle-orm";
import type { CreateSlaPolicy } from "./business.schemas.js";

type Locale = "pt-BR" | "en" | "es";

const NAMES: Record<Locale, { policy: string; calendar: string }> = {
  "pt-BR": { policy: "Padrão (horário comercial)", calendar: "Horário comercial" },
  en: { policy: "Standard (business hours)", calendar: "Business hours" },
  es: { policy: "Estándar (horario laboral)", calendar: "Horario laboral" },
};

const WEEKDAY: [string, string][] = [["08:00", "18:00"]];

/**
 * Política que toda organização nova recebe: seg–sex 08–18 no fuso de São Paulo.
 * Metas em minutos úteis (1 dia útil = 600 min).
 */
export function standardSlaPolicy(locale: Locale = "pt-BR", timezone = "America/Sao_Paulo"): CreateSlaPolicy {
  const n = NAMES[locale] ?? NAMES["pt-BR"];
  return {
    name: n.policy,
    isDefault: true,
    calendar: {
      name: n.calendar, timezone, holidays: [],
      hours: { mon: WEEKDAY, tue: WEEKDAY, wed: WEEKDAY, thu: WEEKDAY, fri: WEEKDAY, sat: [], sun: [] },
    },
    targets: [
      { priority: "critical", firstResponseMinutes: 30, resolutionMinutes: 240 },
      { priority: "high", firstResponseMinutes: 60, resolutionMinutes: 600 },
      { priority: "medium", firstResponseMinutes: 240, resolutionMinutes: 1800 },
      { priority: "low", firstResponseMinutes: 600, resolutionMinutes: 3000 },
    ],
  };
}

/** Grava política + calendário + metas. Roda dentro de withContext (RLS do tenant). */
export async function insertSlaPolicy(tx: Tx, tenantId: string, input: CreateSlaPolicy) {
  let calendarId: string | null = null;
  if (input.calendar) {
    const [cal] = await tx.insert(businessCalendars).values({
      tenantId, name: input.calendar.name, timezone: input.calendar.timezone, hours: input.calendar.hours,
    }).returning();
    calendarId = cal!.id;
    if (input.calendar.holidays.length) {
      await tx.insert(calendarHolidays).values(input.calendar.holidays.map((h) => ({ tenantId, calendarId: cal!.id, day: h.day, name: h.name })));
    }
  }
  if (input.isDefault) await tx.update(slaPolicies).set({ isDefault: false }).where(eq(slaPolicies.isDefault, true));
  const [policy] = await tx.insert(slaPolicies).values({ tenantId, name: input.name, calendarId, isDefault: input.isDefault }).returning();
  await tx.insert(slaTargets).values(input.targets.map((t) => ({ ...t, tenantId, slaPolicyId: policy!.id })));
  return { ...policy!, targets: input.targets };
}
