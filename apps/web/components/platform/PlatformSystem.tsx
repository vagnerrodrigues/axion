"use client";

import { useFormatter, useNow, useTranslations } from "next-intl";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useMe } from "@/components/desk/AppShell";
import { btn, card, Empty, ghostBtn, input, Page } from "@/components/desk/ui";
import { api, ApiError } from "@/lib/desk/api";
import { PlatformTabs } from "./PlatformTabs";

interface Health {
  checkedAt: string; version: string | null;
  api: { uptimeSeconds: number; node: string; rssBytes: number; heapUsedBytes: number };
  db: {
    latencyMs: number; postgres: string; dbBytes: number; connections: number; maxConnections: number; migrations: number; lastMigration: string;
    lastMigrationAt: string; tenants: number; activeTenants: number; identities: number; activeSessions: number; tickets24h: number;
    aiRuns24h: number; aiFailed24h: number; audit24h: number;
  };
  ai: { enabled: boolean; provider: string; model: string | null };
  config: { signupMode: string; requireMfa: boolean };
}
type Kind = "info" | "warning" | "maintenance";
interface Announcement { id: string; kind: Kind; message: Record<string, string>; startsAt: string; endsAt: string | null; endedAt: string | null; createdAt: string }

const bytes = (n: number) => (n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`);
const localToIso = (v: string) => (v ? new Date(v).toISOString() : undefined);

/** Saúde do sistema e avisos para todas as organizações. */
export function PlatformSystem() {
  const t = useTranslations("platform.system");
  const tp = useTranslations("platform");
  const format = useFormatter();
  const me = useMe();
  const nowMs = useNow({ updateInterval: 60_000 }).getTime();
  const [h, setH] = useState<Health | null>(null);
  const [list, setList] = useState<Announcement[]>([]);
  const [msg, setMsg] = useState<{ ok?: string; err?: string } | null>(null);
  const [form, setForm] = useState({ kind: "info" as Kind, pt: "", en: "", es: "", startsAt: "", endsAt: "" });
  const [confirm, setConfirm] = useState<string | null>(null);

  const load = useCallback(() => Promise.all([api.get<Health>("platform/health"), api.get<Announcement[]>("platform/announcements")])
    .then(([a, b]) => { setH(a); setList(b); }), []);
  useEffect(() => {
    let alive = true;
    Promise.all([api.get<Health>("platform/health"), api.get<Announcement[]>("platform/announcements")])
      .then(([a, b]) => { if (alive) { setH(a); setList(b); } }, () => alive && setMsg({ err: tp("error") }));
    return () => { alive = false; };
  }, [tp]);

  if (!me.platformAdmin) return <Page title={tp("title")}><Empty>{tp("forbidden")}</Empty></Page>;

  async function publish(e: FormEvent) {
    e.preventDefault(); setMsg(null);
    try {
      await api.post("platform/announcements", {
        kind: form.kind, message: { "pt-BR": form.pt.trim(), ...(form.en.trim() ? { en: form.en.trim() } : {}), ...(form.es.trim() ? { es: form.es.trim() } : {}) },
        ...(form.startsAt ? { startsAt: localToIso(form.startsAt) } : {}), endsAt: localToIso(form.endsAt) ?? null,
      });
      setForm({ kind: "info", pt: "", en: "", es: "", startsAt: "", endsAt: "" });
      setMsg({ ok: t("published") }); await load();
    } catch (x) { setMsg({ err: x instanceof ApiError && x.status === 400 ? t("invalid") : tp("error") }); }
  }
  async function end(a: Announcement) {
    if (confirm !== a.id) { setConfirm(a.id); return; }
    setConfirm(null); setMsg(null);
    try { await api.post(`platform/announcements/${a.id}/end`, {}); await load(); } catch { setMsg({ err: tp("error") }); }
  }
  const status = (a: Announcement) => {
    if (a.endedAt || (a.endsAt && new Date(a.endsAt).getTime() < nowMs)) return "ended";
    return new Date(a.startsAt).getTime() > nowMs ? "scheduled" : "live";
  };

  const dt = (s: string) => format.dateTime(new Date(s), { dateStyle: "short", timeStyle: "short" });
  const groups = h ? [
    { title: t("api.title"), ok: true, items: [
      [t("api.version"), h.version ?? "—"], [t("api.uptime"), format.number(Math.floor(h.api.uptimeSeconds / 3600)) + " h " + Math.floor((h.api.uptimeSeconds % 3600) / 60) + " min"],
      [t("api.node"), h.api.node], [t("api.memory"), bytes(h.api.rssBytes)],
    ] },
    { title: t("db.title"), ok: h.db.latencyMs < 200 && h.db.connections < h.db.maxConnections * 0.8, items: [
      [t("db.latency"), `${h.db.latencyMs} ms`], [t("db.size"), bytes(h.db.dbBytes)], [t("db.connections"), `${h.db.connections} / ${h.db.maxConnections}`],
      [t("db.migration"), h.db.lastMigration], [t("db.postgres"), h.db.postgres.split(" ")[0]!],
    ] },
    { title: t("ai.title"), ok: h.ai.enabled && (h.db.aiRuns24h === 0 || h.db.aiFailed24h / h.db.aiRuns24h < 0.2), items: [
      [t("ai.status"), h.ai.enabled ? t("ai.on", { provider: h.ai.provider }) : t("ai.off")], [t("ai.model"), h.ai.model ?? "—"],
      [t("ai.runs"), format.number(h.db.aiRuns24h)], [t("ai.failed"), format.number(h.db.aiFailed24h)],
    ] },
    { title: t("usage.title"), ok: true, items: [
      [t("usage.tenants"), `${h.db.activeTenants} / ${h.db.tenants}`], [t("usage.identities"), format.number(h.db.identities)],
      [t("usage.sessions"), format.number(h.db.activeSessions)], [t("usage.tickets"), format.number(h.db.tickets24h)], [t("usage.audit"), format.number(h.db.audit24h)],
    ] },
    { title: t("config.title"), ok: h.config.requireMfa, items: [
      [t("config.signup"), t(`config.signupModes.${h.config.signupMode === "open" ? "open" : h.config.signupMode === "closed" ? "closed" : "approval"}`)],
      [t("config.mfa"), h.config.requireMfa ? t("config.yes") : t("config.no")],
    ] },
  ] : [];

  return (
    <Page title={tp("title")}>
      <PlatformTabs />
      {msg && <p role={msg.err ? "alert" : "status"} className={`mb-4 text-sm ${msg.err ? "text-ax-danger" : "text-ax-success"}`}>{msg.err ?? msg.ok}</p>}
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-base font-semibold">{t("title")}</h2>
        <div className="flex items-center gap-3 text-xs text-ax-muted">
          {h && t("checkedAt", { time: format.dateTime(new Date(h.checkedAt), { timeStyle: "medium" }) })}
          <button className={ghostBtn} type="button" onClick={() => load().catch(() => setMsg({ err: tp("error") }))}>{t("refresh")}</button>
        </div>
      </div>
      <div className="mb-8 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {groups.map((g) => (
          <section key={g.title} className={`${card} p-4`}>
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              <span className={`size-2 rounded-full ${g.ok ? "bg-ax-success" : "bg-ax-warning"}`} aria-hidden="true" />{g.title}
              <span className="sr-only">{g.ok ? t("ok") : t("attention")}</span>
            </h3>
            <dl className="mt-3 space-y-1.5 text-sm">
              {g.items.map(([k, v]) => <div key={k} className="flex justify-between gap-3"><dt className="text-ax-muted">{k}</dt><dd className="truncate text-right tabular-nums" title={v}>{v}</dd></div>)}
            </dl>
          </section>
        ))}
      </div>

      <section className={`${card} mb-6 p-5`}>
        <h2 className="text-base font-semibold">{t("ann.title")}</h2>
        <p className="mt-1 text-sm text-ax-muted">{t("ann.lead")}</p>
        <form onSubmit={publish} className="mt-4 grid gap-3 md:grid-cols-3">
          <label className="grid gap-1 text-sm">{t("ann.kind")}
            <select className={input} value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as Kind })}>
              {(["info", "warning", "maintenance"] as const).map((k) => <option key={k} value={k}>{t(`ann.kinds.${k}`)}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm">{t("ann.startsAt")}<input className={input} type="datetime-local" value={form.startsAt} onChange={(e) => setForm({ ...form, startsAt: e.target.value })} /></label>
          <label className="grid gap-1 text-sm">{t("ann.endsAt")}<input className={input} type="datetime-local" value={form.endsAt} onChange={(e) => setForm({ ...form, endsAt: e.target.value })} /></label>
          <label className="grid gap-1 text-sm md:col-span-3">{t("ann.pt")}<input className={input} required minLength={3} maxLength={500} value={form.pt} onChange={(e) => setForm({ ...form, pt: e.target.value })} /></label>
          <label className="grid gap-1 text-sm md:col-span-3">{t("ann.en")}<input className={input} maxLength={500} value={form.en} onChange={(e) => setForm({ ...form, en: e.target.value })} /></label>
          <label className="grid gap-1 text-sm md:col-span-3">{t("ann.es")}<input className={input} maxLength={500} value={form.es} onChange={(e) => setForm({ ...form, es: e.target.value })} /></label>
          <p className="text-xs text-ax-muted md:col-span-2">{t("ann.hint")}</p>
          <div className="md:text-right"><button className={btn} type="submit">{t("ann.submit")}</button></div>
        </form>
        {list.length > 0 && (
          <ul className="mt-6 divide-y divide-ax-border text-sm">
            {list.map((a) => {
              const st = status(a);
              return (
                <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className={`rounded px-1.5 py-0.5 text-xs ${a.kind === "info" ? "bg-ax-accent/15 text-ax-accent" : a.kind === "warning" ? "bg-ax-warning/15 text-ax-warning" : "bg-ax-danger/15 text-ax-danger"}`}>{t(`ann.kinds.${a.kind}`)}</span>
                      <span className="text-xs text-ax-muted">{t(`ann.status.${st}`)} · {dt(a.startsAt)}{a.endsAt ? ` → ${dt(a.endsAt)}` : ""}</span>
                    </div>
                    <p className={`mt-1 ${st === "ended" ? "text-ax-muted" : ""}`}>{a.message["pt-BR"]}</p>
                  </div>
                  {st !== "ended" && (
                    <button type="button" className={`${ghostBtn} ${confirm === a.id ? "border-ax-danger text-ax-danger" : ""}`} onClick={() => end(a)} onBlur={() => setConfirm(null)}>
                      {confirm === a.id ? tp("confirm") : t("ann.end")}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </Page>
  );
}
