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

type CalendarInput = NonNullable<CreateSlaPolicy["calendar"]>;

/** O nome do calendário é único na organização: repetido, ganha o nome da política e um número. */
export async function insertCalendar(tx: Tx, tenantId: string, policyName: string, input: CalendarInput) {
  const taken = new Set((await tx.select({ name: businessCalendars.name }).from(businessCalendars)).map((c) => c.name));
  let name = input.name;
  for (let n = 1; taken.has(name); n++) name = n === 1 ? `${input.name} · ${policyName}` : `${input.name} · ${policyName} ${n}`;
  const [cal] = await tx.insert(businessCalendars).values({ tenantId, name, timezone: input.timezone, hours: input.hours }).returning();
  if (input.holidays.length) {
    await tx.insert(calendarHolidays).values(input.holidays.map((h) => ({ tenantId, calendarId: cal!.id, day: h.day, name: h.name })));
  }
  return cal!.id;
}

/** Grava política + calendário + metas. Roda dentro de withContext (RLS do tenant). */
export async function insertSlaPolicy(tx: Tx, tenantId: string, input: CreateSlaPolicy) {
  const calendarId = input.calendar ? await insertCalendar(tx, tenantId, input.name, input.calendar) : null;
  if (input.isDefault) await tx.update(slaPolicies).set({ isDefault: false }).where(eq(slaPolicies.isDefault, true));
  const [policy] = await tx.insert(slaPolicies).values({ tenantId, name: input.name, calendarId, isDefault: input.isDefault }).returning();
  await tx.insert(slaTargets).values(input.targets.map((t) => ({ ...t, tenantId, slaPolicyId: policy!.id })));
  return { ...policy!, targets: input.targets };
}
