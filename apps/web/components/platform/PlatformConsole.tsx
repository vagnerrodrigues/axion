"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useMe } from "@/components/desk/AppShell";
import { btn, card, Empty, ghostBtn, input, Page } from "@/components/desk/ui";
import { Link } from "@/i18n/navigation";
import { api, ApiError } from "@/lib/desk/api";
import { PlanBadge, PLANS, usePastRelative } from "./TenantAdmin";
import { PlatformTabs } from "./PlatformTabs";

interface PlatformTenant {
  id: string; name: string; slug: string; status: "active" | "suspended"; createdAt: string; suspendedAt: string | null;
  members: number; admins: number; tickets: number; openTickets: number; tickets30d: number; aiRuns30d: number; lastActivity: string | null;
  plan: (typeof PLANS)[number]; trialEndsAt: string | null; maxUsers: number | null;
}
interface TenantRequest {
  id: string; organizationName: string; locale: string; status: "pending" | "approved" | "rejected"; createdAt: string; decidedAt: string | null;
  requester: { id: string; name: string; email: string };
}
interface TenantAdmin { identityId: string; name: string; email: string; mfa: boolean; since: string }

/** Console do operador da plataforma: todas as organizações, criação com convite de admin, suspensão. */
export function PlatformConsole() {
  const t = useTranslations("platform");
  const format = useFormatter();
  const ago = usePastRelative();
  const me = useMe();
  const [rows, setRows] = useState<PlatformTenant[] | null>(null);
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(50);
  const [err, setErr] = useState<string | null>(null);
  const [form, setForm] = useState({ name: "", adminEmail: "", locale: "pt-BR" });
  const [created, setCreated] = useState<{ name: string; link: string } | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [open, setOpen] = useState<Record<string, TenantAdmin[] | "loading">>({});
  const [requests, setRequests] = useState<TenantRequest[]>([]);
  const [deciding, setDeciding] = useState<string | null>(null);
  const [gate, setGate] = useState<"password_change_required" | "mfa_setup_required" | null>(null);

  const load = useCallback(() => Promise.all([api.get<PlatformTenant[]>("platform/tenants"), api.get<TenantRequest[]>("platform/requests?status=pending")])
    .then(([r, q2]) => { setRows(r); setRequests(q2); }, () => setErr(t("error"))), [t]);
  useEffect(() => {
    let alive = true;
    Promise.all([api.get<PlatformTenant[]>("platform/tenants"), api.get<TenantRequest[]>("platform/requests?status=pending")])
      .then(([r, q2]) => { if (alive) { setRows(r); setRequests(q2); } }, (x) => {
        if (!alive) return;
        const code = x instanceof ApiError ? x.code : "";
        if (code === "password_change_required" || code === "mfa_setup_required") setGate(code);
        else setErr(t("error"));
      });
    return () => { alive = false; };
  }, [t]);

  if (!me.platformAdmin) return <Page title={t("title")}><Empty>{t("forbidden")}</Empty></Page>;
  if (gate)
    return (
      <Page title={t("title")}>
        <section className={`${card} max-w-xl p-6`}>
          <h2 className="text-base font-semibold">{t("gate.title")}</h2>
          <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm">
            <li className={gate === "password_change_required" ? "" : "text-ax-muted line-through"}>{t("gate.password")}</li>
            <li>{t("gate.mfa")}</li>
          </ol>
          <Link href="/settings" className={`${btn} mt-5 inline-block`}>{t("gate.go")}</Link>
        </section>
      </Page>
    );

  async function create(e: FormEvent) {
    e.preventDefault(); setErr(null); setCreated(null);
    try {
      const r = await api.post<{ name: string; inviteToken: string }>("platform/tenants", { name: form.name.trim(), adminEmail: form.adminEmail.trim(), locale: form.locale });
      setCreated({ name: r.name, link: `${location.origin}/${form.locale}/invite#${r.inviteToken}` });
      setForm({ name: "", adminEmail: "", locale: form.locale });
      await load();
    } catch (x) { setErr(x instanceof ApiError && x.status === 400 ? t("invalid") : t("error")); }
  }
  async function decide(r: TenantRequest, action: "approve" | "reject") {
    const key = `${action}:${r.id}`;
    if (action === "reject" && deciding !== key) { setDeciding(key); return; }
    setDeciding(key); setErr(null);
    try { await api.post(`platform/requests/${r.id}/${action}`, {}); await load(); }
    catch { setErr(t("error")); }
    setDeciding(null);
  }
  async function setStatus(tn: PlatformTenant) {
    if (confirm !== tn.id) { setConfirm(tn.id); return; }
    setConfirm(null); setErr(null);
    try { await api.post(`platform/tenants/${tn.id}/${tn.status === "active" ? "suspend" : "reactivate"}`, {}); await load(); }
    catch { setErr(t("error")); }
  }
  const closeAdmins = (id: string) => setOpen((o) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== id)));
  async function toggleAdmins(id: string) {
    if (open[id]) { closeAdmins(id); return; }
    setOpen((o) => ({ ...o, [id]: "loading" }));
    try { const a = await api.get<TenantAdmin[]>(`platform/tenants/${id}/admins`); setOpen((o) => ({ ...o, [id]: a })); }
    catch { closeAdmins(id); setErr(t("error")); }
  }

  const list = (rows ?? []).filter((r) => !q || `${r.name} ${r.slug}`.toLowerCase().includes(q.toLowerCase()));
  const active = rows?.filter((r) => r.status === "active").length ?? 0;
  const kpis = [
    { label: t("kpi.pending"), value: requests.length },
    { label: t("kpi.tenants"), value: rows?.length ?? 0 },
    { label: t("kpi.active"), value: active },
    { label: t("kpi.users"), value: rows?.reduce((s, r) => s + r.members, 0) ?? 0 },
    { label: t("kpi.tickets30d"), value: rows?.reduce((s, r) => s + r.tickets30d, 0) ?? 0 },
    { label: t("kpi.ai30d"), value: rows?.reduce((s, r) => s + r.aiRuns30d, 0) ?? 0 },
  ];

  return (
    <Page title={t("title")}>
      <PlatformTabs />
      <p className="mb-6 text-sm text-ax-muted">{t("lead")}</p>
      <dl className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-6">
        {kpis.map((k) => (
          <div key={k.label} className={`${card} p-4`}>
            <dt className="text-xs text-ax-muted">{k.label}</dt>
            <dd className="mt-1 text-2xl font-semibold tabular-nums">{format.number(k.value)}</dd>
          </div>
        ))}
      </dl>

      <section className={`${card} mb-6 p-5`} aria-labelledby="req-title">
        <h2 id="req-title" className="text-base font-semibold">{t("requests.title")}</h2>
        <p className="mt-1 text-sm text-ax-muted">{t("requests.lead")}</p>
        {requests.length === 0 ? <p className="mt-4 text-sm text-ax-muted">{t("requests.empty")}</p> : (
          <ul className="mt-4 divide-y divide-ax-border text-sm">
            {requests.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div>
                  <div className="font-medium">{r.organizationName}</div>
                  <div className="text-xs text-ax-muted">{r.requester.name} · {r.requester.email} · {ago(r.createdAt)}</div>
                </div>
                <div className="flex gap-2">
                  <button className={btn} type="button" disabled={deciding === `approve:${r.id}`} onClick={() => decide(r, "approve")}>{t("requests.approve")}</button>
                  <button className={`${ghostBtn} ${deciding === `reject:${r.id}` ? "border-ax-danger text-ax-danger" : ""}`} type="button"
                    onClick={() => decide(r, "reject")} onBlur={() => setDeciding((d) => (d === `reject:${r.id}` ? null : d))}>
                    {deciding === `reject:${r.id}` ? t("confirm") : t("requests.reject")}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className={`${card} mb-6 p-5`}>
        <h2 className="text-base font-semibold">{t("create.title")}</h2>
        <p className="mt-1 text-sm text-ax-muted">{t("create.lead")}</p>
        <form onSubmit={create} className="mt-4 flex flex-wrap items-end gap-3">
          <label className="grid min-w-56 flex-1 gap-1 text-sm">{t("create.name")}<input className={input} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} minLength={2} required /></label>
          <label className="grid min-w-56 flex-1 gap-1 text-sm">{t("create.adminEmail")}<input className={input} type="email" value={form.adminEmail} onChange={(e) => setForm({ ...form, adminEmail: e.target.value })} required /></label>
          <label className="grid gap-1 text-sm">{t("create.locale")}
            <select className={input} value={form.locale} onChange={(e) => setForm({ ...form, locale: e.target.value })}>
              <option value="pt-BR">Português (Brasil)</option><option value="en">English</option><option value="es">Español</option>
            </select>
          </label>
          <button className={btn} type="submit">{t("create.submit")}</button>
        </form>
        {created && (
          <div className="mt-4 rounded-ax border border-ax-accent/40 bg-ax-accent/5 p-3 text-sm">
            <p className="mb-2">{t("create.done", { name: created.name })}</p>
            <input className={`${input} font-mono text-xs`} readOnly value={created.link} onFocus={(e) => e.target.select()} aria-label={t("create.link")} />
            <p className="mt-2 text-xs text-ax-muted">{t("create.once")}</p>
          </div>
        )}
      </section>

      {err && <p role="alert" className="mb-4 text-sm text-ax-danger">{err}</p>}
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-base font-semibold">{t("list")}</h2>
        <input className={`${input} max-w-xs`} type="search" placeholder={t("search")} aria-label={t("search")} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {rows === null ? null : list.length === 0 ? <Empty>{t("empty")}</Empty> : (
        <div className={`${card} overflow-x-auto`}>
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-ax-muted">
              <tr>
                <th className="px-4 py-3 font-normal">{t("cols.name")}</th><th className="px-2 py-3 font-normal">{t("cols.status")}</th>
                <th className="px-2 py-3 text-right font-normal">{t("cols.users")}</th><th className="px-2 py-3 text-right font-normal">{t("cols.open")}</th>
                <th className="px-2 py-3 text-right font-normal">{t("cols.tickets30d")}</th><th className="px-2 py-3 text-right font-normal">{t("cols.ai30d")}</th>
                <th className="px-2 py-3 font-normal">{t("cols.lastActivity")}</th><th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {list.slice(0, limit).map((tn) => {
                const admins = open[tn.id];
                return [
                  <tr key={tn.id} className="border-t border-ax-border">
                    <td className="px-4 py-3">
                      <Link href={`/platform/tenants/${tn.id}`} className="font-medium hover:text-ax-accent hover:underline">{tn.name}</Link>
                      <div className="text-xs text-ax-muted">{t("since", { date: format.dateTime(new Date(tn.createdAt), { dateStyle: "medium" }) })}</div>
                    </td>
                    <td className="px-2 py-3">
                      <span className="mr-1.5"><PlanBadge plan={tn.plan} trialEndsAt={tn.trialEndsAt} /></span>
                      <span className={`rounded px-2 py-0.5 text-xs font-medium ${tn.status === "active" ? "bg-ax-success/15 text-ax-success" : "bg-ax-danger/15 text-ax-danger"}`}>{t(`status.${tn.status}`)}</span>
                    </td>
                    <td className="px-2 py-3 text-right tabular-nums">{tn.members}{tn.maxUsers != null && <span className="text-ax-muted">/{tn.maxUsers}</span>}</td>
                    <td className="px-2 py-3 text-right tabular-nums">{tn.openTickets}</td>
                    <td className="px-2 py-3 text-right tabular-nums">{tn.tickets30d}</td>
                    <td className="px-2 py-3 text-right tabular-nums">{tn.aiRuns30d}</td>
                    <td className="px-2 py-3 text-xs text-ax-muted">{tn.lastActivity ? ago(tn.lastActivity) : "—"}</td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <button className="mr-3 text-xs text-ax-accent hover:underline" type="button" aria-expanded={!!admins} onClick={() => toggleAdmins(tn.id)}>{t("admins", { n: tn.admins })}</button>
                      <button className={`${ghostBtn} ${confirm === tn.id ? "border-ax-danger text-ax-danger" : ""}`} type="button" onClick={() => setStatus(tn)} onBlur={() => setConfirm(null)}>
                        {confirm === tn.id ? t("confirm") : tn.status === "active" ? t("suspend") : t("reactivate")}
                      </button>
                    </td>
                  </tr>,
                  admins && (
                    <tr key={`${tn.id}-admins`} className="bg-ax-bg/40">
                      <td colSpan={8} className="px-4 py-3 text-xs">
                        {admins === "loading" ? "…" : admins.length === 0 ? t("noAdmins") : (
                          <ul className="space-y-1">
                            {admins.map((a) => <li key={a.identityId}><b>{a.name}</b> · {a.email} · {a.mfa ? t("mfaOn") : <span className="text-ax-warning">{t("mfaOff")}</span>}</li>)}
                          </ul>
                        )}
                      </td>
                    </tr>
                  ),
                ];
              })}
            </tbody>
          </table>
          {list.length > limit && (
            <div className="border-t border-ax-border p-3 text-center">
              <button className={ghostBtn} type="button" onClick={() => setLimit((l) => l + 50)}>{t("more", { shown: limit, total: list.length })}</button>
            </div>
          )}
        </div>
      )}
    </Page>
  );
}
