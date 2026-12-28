"use client";

import { useTranslations } from "next-intl";
import { useState, type FormEvent } from "react";
import { api, ApiError, PRIORITIES, type SlaPolicy } from "@/lib/desk/api";
import { btn, card, ghostBtn, input, PriorityBadge } from "./ui";

export const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

/** Metas iniciais de uma política nova, em horas (as mesmas da política padrão). */
const START = { critical: [0.5, 4], high: [1, 10], medium: [4, 30], low: [10, 50] } as const;

type Day = { on: boolean; from: string; to: string };

function initialDays(policy?: SlaPolicy): Record<string, Day> {
  return Object.fromEntries(DAYS.map((d, i) => {
    const slots = policy?.calendar?.hours[d] ?? [];
    const on = policy?.calendar ? slots.length > 0 : i < 5;
    return [d, { on, from: slots[0]?.[0] ?? "08:00", to: slots.at(-1)?.[1] ?? "18:00" }];
  }));
}

/** Cria ou edita uma política de SLA. Na edição o horário só é enviado se for mexido. */
export function SlaForm({ policy, onDone, onCancel }: { policy?: SlaPolicy; onDone: () => void; onCancel: () => void }) {
  const t = useTranslations("desk.slaPolicies");
  const [allDay, setAllDay] = useState(policy ? !policy.calendar : false);
  const [days, setDays] = useState(() => initialDays(policy));
  const [timezone, setTimezone] = useState(policy?.calendar?.timezone ?? "America/Sao_Paulo");
  const [touched, setTouched] = useState(!policy);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const split = Object.values(policy?.calendar?.hours ?? {}).some((s) => s.length > 1);

  const setDay = (d: string, patch: Partial<Day>) => { setTouched(true); setDays((all) => ({ ...all, [d]: { ...all[d]!, ...patch } })); };

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const minutes = (k: string) => Math.max(1, Math.round(Number(f.get(k)) * 60));
    if (!allDay && touched && !Object.values(days).some((d) => d.on && d.from < d.to)) return setError(t("noHours"));
    if (!allDay && touched && Object.values(days).some((d) => d.on && d.from >= d.to)) return setError(t("badHours"));
    const calendar = allDay ? null : {
      name: policy?.calendar?.name ?? t("calendarName"), timezone: timezone.trim(),
      hours: Object.fromEntries(DAYS.map((d) => [d, days[d]!.on ? [[days[d]!.from, days[d]!.to]] : []])),
    };
    const body = {
      name: String(f.get("name")),
      targets: PRIORITIES.map((p) => ({ priority: p, firstResponseMinutes: minutes(`fr-${p}`), resolutionMinutes: minutes(`res-${p}`) })),
    };
    const makeDefault = f.get("isDefault") === "on";
    setBusy(true); setError(null);
    try {
      if (policy) await api.patch(`sla-policies/${policy.id}`, { ...body, ...(touched && { calendar }), ...(makeDefault && { isDefault: true }) });
      else await api.post("sla-policies", { ...body, isDefault: makeDefault, ...(calendar && { calendar }) });
      onDone();
    } catch (err) {
      setError(err instanceof ApiError && err.code === "duplicate" ? t("duplicate") : t("saveError"));
      setBusy(false);
    }
  }

  const hoursOf = (p: (typeof PRIORITIES)[number], k: "firstResponseMinutes" | "resolutionMinutes") => {
    const tg = policy?.targets.find((x) => x.priority === p);
    return tg ? Number((tg[k] / 60).toFixed(4)) : START[p][k === "firstResponseMinutes" ? 0 : 1];
  };

  return (
    <form onSubmit={submit} className={`${card} mb-6 grid gap-4 p-4 text-sm`}>
      <b className="text-base">{policy ? t("editTitle", { name: policy.name }) : t("new")}</b>
      <div className="grid gap-3 md:grid-cols-2">
        <label className="grid gap-1">{t("name")}<input className={input} name="name" required maxLength={120} defaultValue={policy?.name} autoFocus /></label>
        {!policy?.isDefault && <label className="flex items-center gap-2 self-end py-2"><input type="checkbox" name="isDefault" />{t("makeDefault")}</label>}
      </div>

      <fieldset className="grid gap-2">
        <legend className="mb-1 font-medium">{t("targets")}</legend>
        {PRIORITIES.map((p) => (
          <div key={p} className="grid grid-cols-[6rem_1fr_1fr] items-end gap-3">
            <span className="py-2"><PriorityBadge p={p} /></span>
            {(["firstResponseMinutes", "resolutionMinutes"] as const).map((k) => (
              <label key={k} className="grid gap-1 text-xs text-ax-muted">{t(k === "firstResponseMinutes" ? "firstResponseHours" : "resolutionHours")}
                <input className={`${input} text-ax-text`} name={`${k === "firstResponseMinutes" ? "fr" : "res"}-${p}`} type="number" step="any" min="0.01" required defaultValue={hoursOf(p, k)} />
              </label>
            ))}
          </div>
        ))}
      </fieldset>

      <fieldset className="grid gap-2">
        <legend className="mb-1 font-medium">{t("schedule")}</legend>
        <label className="flex items-center gap-2"><input type="checkbox" checked={allDay} onChange={(e) => { setTouched(true); setAllDay(e.target.checked); }} />{t("allDay")}</label>
        {!allDay && <>
          {DAYS.map((d) => (
            <div key={d} className="flex flex-wrap items-center gap-2">
              <label className="flex w-24 items-center gap-2"><input type="checkbox" checked={days[d]!.on} onChange={(e) => setDay(d, { on: e.target.checked })} />{t(`days.${d}`)}</label>
              <input className={`${input} max-w-32`} type="time" aria-label={`${t(`days.${d}`)} ${t("from")}`} value={days[d]!.from} disabled={!days[d]!.on} onChange={(e) => setDay(d, { from: e.target.value })} />
              <input className={`${input} max-w-32`} type="time" aria-label={`${t(`days.${d}`)} ${t("to")}`} value={days[d]!.to} disabled={!days[d]!.on} onChange={(e) => setDay(d, { to: e.target.value })} />
            </div>
          ))}
          <label className="grid max-w-xs gap-1">{t("timezone")}<input className={input} required value={timezone} onChange={(e) => { setTouched(true); setTimezone(e.target.value); }} /></label>
          {split && <p className="text-xs text-ax-warning">{t("splitNote")}</p>}
        </>}
      </fieldset>

      {policy && <p className="text-xs text-ax-muted">{t("editNote")}</p>}
      {error && <p role="alert" className="text-ax-danger">{error}</p>}
      <div className="flex gap-2">
        <button className={btn} type="submit" disabled={busy}>{t("save")}</button>
        <button className={ghostBtn} type="button" onClick={onCancel}>{t("cancel")}</button>
      </div>
    </form>
  );
}
