"use client";

import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Link } from "@/i18n/navigation";
import { api, PRIORITIES, type Client, type SlaPolicy } from "@/lib/desk/api";
import { useMe } from "./AppShell";
import { DAYS, SlaForm } from "./SlaForm";
import { btn, card, Empty, ghostBtn, Page, PriorityBadge } from "./ui";

/** Políticas de SLA da organização: a padrão e as específicas de cada cliente. */
export function SlaPolicies() {
  const t = useTranslations("desk.slaPolicies");
  const locale = useLocale();
  const me = useMe();
  const [rows, setRows] = useState<SlaPolicy[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [clients, setClients] = useState<Client[]>([]);
  /** null = fechado; "new" = política nova; id = editando. */
  const [editing, setEditing] = useState<string | null>(null);
  const isManager = ["admin", "manager"].includes(me.role ?? "");
  const hasDefault = rows?.some((p) => p.isDefault) ?? true;

  useEffect(() => {
    let alive = true;
    api.get<SlaPolicy[]>("sla-policies").then((r) => alive && setRows(r), () => alive && setRows([]));
    api.get<Client[]>("clients").then((r) => alive && setClients(r), () => {});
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

  async function saved() {
    setEditing(null);
    setRows(await api.get<SlaPolicy[]>("sla-policies").catch(() => rows ?? []));
  }

  /** Em 24x7 o prazo é corrido: não se fala em hora útil. */
  const dur = (m: number, business: boolean) => (m % 60 === 0
    ? t(business ? "hours" : "plainHours", { n: m / 60 }) : t(business ? "minutes" : "plainMinutes", { n: m }));

  return (
    <Page title={t("title")} actions={isManager && <>
      {!hasDefault && <button className={ghostBtn} type="button" disabled={busy} onClick={createStandard}>{t("createStandard")}</button>}
      <button className={btn} type="button" onClick={() => setEditing("new")}>{t("new")}</button>
    </>}>
      <p className="mb-6 max-w-3xl text-sm text-ax-muted">{t("lead")}</p>
      {error && <p role="alert" className="mb-4 text-sm text-ax-danger">{error}</p>}
      {editing && (
        <SlaForm key={editing} policy={rows?.find((p) => p.id === editing)} onDone={() => void saved()} onCancel={() => setEditing(null)} />
      )}
      {rows === null ? null : rows.length === 0 ? <Empty>{t("empty")}</Empty> : (
        <div className="grid gap-4 lg:grid-cols-2">
          {rows.map((p) => (
            <article key={p.id} className={`${card} p-4 text-sm`}>
              <header className="mb-3 flex items-center justify-between gap-2">
                <b className="text-base">{p.name}</b>
                <span className="flex items-center gap-2">
                  {p.isDefault && <span className="rounded bg-ax-accent/15 px-2 py-0.5 text-xs font-medium text-ax-accent">{t("default")}</span>}
                  {isManager && <button className={ghostBtn} type="button" onClick={() => { setEditing(p.id); window.scrollTo({ top: 0, behavior: "smooth" }); }}>{t("edit")}</button>}
                </span>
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
                        <td className="py-2">{dur(tg.firstResponseMinutes, !!p.calendar)}</td>
                        <td className="py-2">{dur(tg.resolutionMinutes, !!p.calendar)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {clients.some((c) => c.slaPolicyId === p.id) && (
                <p className="mt-3 border-t border-ax-border pt-3 text-xs text-ax-muted">
                  {t("clients")}{" "}
                  {clients.filter((c) => c.slaPolicyId === p.id).map((c, i) => (
                    <span key={c.id}>{i > 0 && ", "}<Link href={`/clients/${c.id}`} className="text-ax-accent hover:underline">{c.name}</Link></span>
                  ))}
                </p>
              )}
            </article>
          ))}
        </div>
      )}
      {rows?.some((p) => p.calendar) && <p className="mt-4 text-xs text-ax-muted">{t("businessNote")}</p>}
    </Page>
  );
}
