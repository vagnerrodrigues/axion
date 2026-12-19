"use client";

import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { api, PRIORITIES, type SlaPolicy } from "@/lib/desk/api";
import { useMe } from "./AppShell";
import { btn, card, Empty, Page, PriorityBadge } from "./ui";

const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

/** Políticas de SLA da organização: metas por prioridade e calendário de atendimento. */
export function SlaPolicies() {
  const t = useTranslations("desk.slaPolicies");
  const locale = useLocale();
  const me = useMe();
  const [rows, setRows] = useState<SlaPolicy[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isManager = ["admin", "manager"].includes(me.role ?? "");
  const hasDefault = rows?.some((p) => p.isDefault) ?? true;

  useEffect(() => {
    let alive = true;
    api.get<SlaPolicy[]>("sla-policies").then((r) => alive && setRows(r), () => alive && setRows([]));
    return () => { alive = false; };
  }, []);

  async function createStandard() {
    setBusy(true); setError(null);
    try {
      const p = await api.post<SlaPolicy>("sla-policies/standard", { locale });
      setRows(await api.get<SlaPolicy[]>("sla-policies").catch(() => [p]));
    } catch { setError(t("error")); }
    setBusy(false);
  }

  const dur = (m: number) => (m % 60 === 0 ? t("hours", { n: m / 60 }) : t("minutes", { n: m }));

  return (
    <Page title={t("title")} actions={isManager && !hasDefault && (
      <button className={btn} type="button" disabled={busy} onClick={createStandard}>{t("createStandard")}</button>
    )}>
      <p className="mb-6 max-w-3xl text-sm text-ax-muted">{t("lead")}</p>
      {error && <p role="alert" className="mb-4 text-sm text-ax-danger">{error}</p>}
      {rows === null ? null : rows.length === 0 ? <Empty>{t("empty")}</Empty> : (
        <div className="grid gap-4 lg:grid-cols-2">
          {rows.map((p) => (
            <article key={p.id} className={`${card} p-4 text-sm`}>
              <header className="mb-3 flex items-center justify-between gap-2">
                <b className="text-base">{p.name}</b>
                {p.isDefault && <span className="rounded bg-ax-accent/15 px-2 py-0.5 text-xs font-medium text-ax-accent">{t("default")}</span>}
              </header>
              <p className="mb-3 text-xs text-ax-muted">
                {p.calendar ? `${p.calendar.name} · ${p.calendar.timezone}` : t("allDay")}
              </p>
              {p.calendar && (
                <ul className="mb-4 flex flex-wrap gap-1 text-xs">
                  {DAYS.map((d) => {
                    const slots = p.calendar!.hours[d] ?? [];
                    return (
                      <li key={d} className={`rounded px-2 py-1 ${slots.length ? "bg-ax-surface-2" : "text-ax-muted line-through"}`}>
                        {t(`days.${d}`)} {slots.map(([a, b]) => `${a}–${b}`).join(", ")}
                      </li>
                    );
                  })}
                </ul>
              )}
              <table className="w-full text-left">
                <thead className="text-xs text-ax-muted">
                  <tr><th className="py-1 font-normal">{t("priority")}</th><th className="py-1 font-normal">{t("firstResponse")}</th><th className="py-1 font-normal">{t("resolution")}</th></tr>
                </thead>
                <tbody>
                  {PRIORITIES.map((pr) => {
                    const tg = p.targets.find((x) => x.priority === pr);
                    if (!tg) return null;
                    return (
                      <tr key={pr} className="border-t border-ax-border">
                        <td className="py-2"><PriorityBadge p={pr} /></td>
                        <td className="py-2">{dur(tg.firstResponseMinutes)}</td>
                        <td className="py-2">{dur(tg.resolutionMinutes)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </article>
          ))}
        </div>
      )}
      {rows?.some((p) => p.calendar) && <p className="mt-4 text-xs text-ax-muted">{t("businessNote")}</p>}
    </Page>
  );
}
