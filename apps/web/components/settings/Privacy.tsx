"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { btn, card, ghostBtn, input } from "@/components/desk/ui";
import { api } from "@/lib/desk/api";

interface Grant {
  id: string; reason: string | null; expiresAt: string; revokedAt: string | null; createdAt: string; grantedByName: string; active: boolean;
  sessions: { at: string; actorName: string | null }[];
}
const HOURS = [1, 24, 72, 168] as const;

/** Acesso do suporte AXION (consentimento com prazo) e exportação dos dados da organização (LGPD). Só admin. */
export function Privacy() {
  const t = useTranslations("settings.privacy");
  const format = useFormatter();
  const [grants, setGrants] = useState<Grant[] | null>(null);
  const [form, setForm] = useState({ hours: 24 as (typeof HOURS)[number], reason: "" });
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api.get<Grant[]>("support-access").then(setGrants), []);
  useEffect(() => {
    let alive = true;
    api.get<Grant[]>("support-access").then((g) => alive && setGrants(g), () => alive && setMsg({ err: t("error") }));
    return () => { alive = false; };
  }, [t]);

  async function grant(e: FormEvent) {
    e.preventDefault(); setMsg({});
    try { await api.post("support-access", { hours: form.hours, ...(form.reason.trim() ? { reason: form.reason.trim() } : {}) }); setForm({ ...form, reason: "" }); setMsg({ ok: t("granted") }); await load(); }
    catch { setMsg({ err: t("error") }); }
  }
  async function revoke(id: string) {
    setMsg({});
    try { await api.post(`support-access/${id}/revoke`, {}); setMsg({ ok: t("revoked") }); await load(); } catch { setMsg({ err: t("error") }); }
  }
  async function exportData() {
    setBusy(true); setMsg({});
    try {
      const data = await api.get<unknown>("tenant/export");
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url; a.download = `axion-export-${new Date().toISOString().slice(0, 10)}.json`; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMsg({ ok: t("exported") });
    } catch { setMsg({ err: t("error") }); }
    setBusy(false);
  }
  const dt = (s: string) => format.dateTime(new Date(s), { dateStyle: "short", timeStyle: "short" });
  const active = grants?.find((g) => g.active);

  return (
    <div className="grid max-w-3xl gap-6">
      {(msg.ok || msg.err) && <p role={msg.err ? "alert" : "status"} className={`text-sm ${msg.err ? "text-ax-danger" : "text-ax-success"}`}>{msg.err ?? msg.ok}</p>}
      <section className={`${card} p-5`}>
        <h2 className="text-base font-semibold">{t("support.title")}</h2>
        <p className="mt-1 text-sm text-ax-muted">{t("support.lead")}</p>
        {active ? (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-ax border border-ax-warning/40 bg-ax-warning/10 p-3 text-sm">
            <span>{t("support.activeUntil", { date: dt(active.expiresAt) })}{active.reason ? ` · ${active.reason}` : ""}</span>
            <button className={ghostBtn} type="button" onClick={() => revoke(active.id)}>{t("support.revoke")}</button>
          </div>
        ) : (
          <form onSubmit={grant} className="mt-4 flex flex-wrap items-end gap-3">
            <label className="grid gap-1 text-sm">{t("support.duration")}
              <select className={input} value={form.hours} onChange={(e) => setForm({ ...form, hours: Number(e.target.value) as (typeof HOURS)[number] })}>
                {HOURS.map((h) => <option key={h} value={h}>{t(`support.hours.h${h}`)}</option>)}
              </select>
            </label>
            <label className="grid min-w-56 flex-1 gap-1 text-sm">{t("support.reason")}<input className={input} maxLength={500} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></label>
            <button className={btn} type="submit">{t("support.grant")}</button>
          </form>
        )}
        {grants && grants.length > 0 && (
          <ul className="mt-4 divide-y divide-ax-border text-sm">
            {grants.map((g) => (
              <li key={g.id} className="py-2">
                <div className="flex flex-wrap justify-between gap-2">
                  <span>{t("support.by", { name: g.grantedByName, date: dt(g.createdAt) })}{g.reason ? ` · ${g.reason}` : ""}</span>
                  <span className="text-xs text-ax-muted">{g.active ? t("support.status.active") : g.revokedAt ? t("support.status.revoked") : t("support.status.expired")}</span>
                </div>
                {g.sessions.length > 0 && (
                  <ul className="mt-1 text-xs text-ax-muted">
                    {g.sessions.map((s, i) => <li key={i}>{t("support.used", { name: s.actorName ?? "—", date: dt(s.at) })}</li>)}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className={`${card} p-5`}>
        <h2 className="text-base font-semibold">{t("data.title")}</h2>
        <p className="mt-1 text-sm text-ax-muted">{t("data.lead")}</p>
        <button className={`${btn} mt-4`} type="button" disabled={busy} onClick={exportData}>{busy ? t("data.exporting") : t("data.export")}</button>
        <p className="mt-3 text-xs text-ax-muted">{t("data.deletion")}</p>
      </section>
    </div>
  );
}
