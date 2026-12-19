"use client";

import { useFormatter, useLocale, useNow, useTranslations } from "next-intl";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useMe } from "@/components/desk/AppShell";
import { btn, card, Empty, ghostBtn, input, Page } from "@/components/desk/ui";
import { Link, useRouter } from "@/i18n/navigation";
import { api, ApiError, type Role } from "@/lib/desk/api";
import { PlatformTabs } from "./PlatformTabs";

export const PLANS = ["trial", "starter", "pro", "enterprise"] as const;
type Plan = (typeof PLANS)[number];
export const MODULE_KEYS = ["ai", "portal", "kb", "flow", "projects", "assets", "itsm"] as const;
type ModuleKey = (typeof MODULE_KEYS)[number];
/** Mesmos valores sugeridos da API (apps/api/src/platform/modules.ts). null = sem limite. */
const PRESETS: Record<Plan, { maxUsers: number | null; aiDailyRuns: number | null }> = {
  trial: { maxUsers: 5, aiDailyRuns: 50 }, starter: { maxUsers: 10, aiDailyRuns: 100 },
  pro: { maxUsers: 50, aiDailyRuns: 500 }, enterprise: { maxUsers: null, aiDailyRuns: null },
};
const ROLES: Role[] = ["admin", "manager", "coordinator", "technician", "requester"];
const DAY = 86_400_000;

interface Detail {
  id: string; name: string; slug: string; status: "active" | "suspended"; createdAt: string; suspendedAt: string | null;
  defaultLocale: string; timezone: string; currency: string; plan: Plan; trialEndsAt: string | null;
  maxUsers: number | null; aiDailyRuns: number | null; modules: Record<ModuleKey, boolean>; notes: string | null;
  support: { id: string; expiresAt: string; reason: string | null; grantedBy: string; createdAt: string } | null;
  lifecycle: { deletionRequestedAt: string | null; deletionRequestedBy: string | null; purgeAfter: string | null };
  usage: { members: number; openInvitations: number; tickets: number; openTickets: number; clients: number; aiRunsToday: number; hoursMonth: number };
}
interface MemberRow { identityId: string; name: string; email: string; role: Role; active: boolean; mfa: boolean; since: string; lastLogin: string | null }
interface InviteRow { id: string; email: string; role: Role; expiresAt: string; createdAt: string }
interface AuditRow { id: string; actorType: string; actorName: string | null; action: string; targetType: string | null; at: string; metadata: { platform?: boolean } | null }

const Card = ({ title, lead, children, id }: { title: string; lead?: string; children: ReactNode; id?: string }) => (
  <section className={`${card} p-5`} aria-labelledby={id}>
    <h2 id={id} className="text-base font-semibold">{title}</h2>
    {lead && <p className="mt-1 text-sm text-ax-muted">{lead}</p>}
    <div className="mt-4">{children}</div>
  </section>
);

/** Data relativa sem "em X segundos" por relógio adiantado: o passado nunca vira futuro. */
export function usePastRelative() {
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  return (iso: string) => {
    const d = new Date(iso);
    return format.relativeTime(d.getTime() > now.getTime() ? now : d, now);
  };
}

const toDateInput = (iso: string | null) => (iso ? new Date(iso).toISOString().slice(0, 10) : "");
const numOrNull = (s: string) => (s.trim() === "" ? null : Math.max(0, Math.floor(Number(s))));

/** Gestão de uma organização pelo operador: uso x limites, plano, módulos, dados, usuários, convites e auditoria. */
export function TenantAdmin({ id }: { id: string }) {
  const t = useTranslations("platform.detail");
  const tp = useTranslations("platform");
  const tr = useTranslations("settings.roles");
  const format = useFormatter();
  const ago = usePastRelative();
  const me = useMe();
  const nowMs = useNow({ updateInterval: 60_000 }).getTime();
  const [d, setD] = useState<Detail | null>(null);
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [invites, setInvites] = useState<InviteRow[]>([]);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [missing, setMissing] = useState(false);
  const [msg, setMsg] = useState<{ ok?: string; err?: string } | null>(null);
  const [plan, setPlan] = useState({ plan: "trial" as Plan, trialEndsAt: "", maxUsers: "", aiDailyRuns: "" });
  const [data, setData] = useState({ name: "", defaultLocale: "pt-BR", timezone: "" });
  const [notes, setNotes] = useState("");
  const [inv, setInv] = useState({ email: "", role: "admin" as Role });
  const [link, setLink] = useState<{ label: string; url: string } | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [purgeName, setPurgeName] = useState("");
  const locale = useLocale();
  const router = useRouter();

  const fill = useCallback((x: Detail) => {
    setD(x);
    setPlan({ plan: x.plan, trialEndsAt: toDateInput(x.trialEndsAt), maxUsers: x.maxUsers?.toString() ?? "", aiDailyRuns: x.aiDailyRuns?.toString() ?? "" });
    setData({ name: x.name, defaultLocale: x.defaultLocale, timezone: x.timezone });
    setNotes(x.notes ?? "");
  }, []);
  const loadSide = useCallback(() => Promise.all([
    api.get<MemberRow[]>(`platform/tenants/${id}/members`), api.get<InviteRow[]>(`platform/tenants/${id}/invitations`),
    api.get<AuditRow[]>(`platform/tenants/${id}/audit?limit=50`),
  ]).then(([m, i, a]) => { setMembers(m); setInvites(i); setAudit(a); }), [id]);

  useEffect(() => {
    let alive = true;
    api.get<Detail>(`platform/tenants/${id}`).then((x) => { if (alive) fill(x); }, (e) => {
      if (!alive) return;
      if (e instanceof ApiError && (e.status === 404 || e.status === 400)) setMissing(true); else setMsg({ err: tp("error") });
    });
    loadSide().catch(() => alive && setMsg({ err: tp("error") }));
    return () => { alive = false; };
  }, [id, fill, loadSide, tp]);

  if (!me.platformAdmin) return <Page title={tp("title")}><Empty>{tp("forbidden")}</Empty></Page>;
  if (missing) return <Page title={tp("title")}><Empty>{t("notFound")}</Empty></Page>;
  if (!d) return <Page title={tp("title")}><p className="text-sm text-ax-muted" aria-busy="true">…</p></Page>;

  const errText = (x: unknown) => (x instanceof ApiError && x.code === "platform_role" ? t("noPermission") : tp("error"));

  async function save(patch: Record<string, unknown>, ok = t("saved")) {
    setMsg(null);
    try { fill(await api.patch<Detail>(`platform/tenants/${id}`, patch)); setMsg({ ok }); await loadSide(); }
    catch (x) { setMsg({ err: x instanceof ApiError && x.status === 400 ? t("invalid") : errText(x) }); }
  }
  function choosePlan(p: Plan) {
    const pre = PRESETS[p];
    setPlan({
      plan: p, maxUsers: pre.maxUsers?.toString() ?? "", aiDailyRuns: pre.aiDailyRuns?.toString() ?? "",
      trialEndsAt: p === "trial" ? plan.trialEndsAt || toDateInput(new Date(Date.now() + 30 * DAY).toISOString()) : "",
    });
  }
  function savePlan(e: FormEvent) {
    e.preventDefault();
    const maxUsers = numOrNull(plan.maxUsers);
    void save({
      plan: plan.plan, maxUsers: maxUsers === 0 ? 1 : maxUsers, aiDailyRuns: numOrNull(plan.aiDailyRuns),
      // fim do dia escolhido, no fuso do navegador do operador
      trialEndsAt: plan.plan === "trial" && plan.trialEndsAt ? new Date(`${plan.trialEndsAt}T23:59:59`).toISOString() : null,
    });
  }
  async function createInvite(e: FormEvent) {
    e.preventDefault(); setMsg(null); setLink(null);
    try {
      const r = await api.post<{ token: string; email: string }>(`platform/tenants/${id}/invitations`, { email: inv.email.trim(), role: inv.role });
      setLink({ label: t("inviteLink", { email: r.email }), url: `${location.origin}/${d!.defaultLocale}/invite#${r.token}` });
      setInv({ email: "", role: "admin" });
      await loadSide();
    } catch (x) { setMsg({ err: x instanceof ApiError && x.status === 400 ? t("invalid") : errText(x) }); }
  }
  function armed(key: string) {
    if (confirm === key) { setConfirm(null); return true; }
    setConfirm(key); return false;
  }
  async function resetMfa(m: MemberRow) {
    if (!armed(`mfa:${m.identityId}`)) return;
    setMsg(null);
    try { await api.post(`platform/tenants/${id}/members/${m.identityId}/reset-mfa`, {}); setMsg({ ok: t("mfaResetDone", { name: m.name }) }); await loadSide(); }
    catch (x) { setMsg({ err: errText(x) }); }
  }
  async function passwordLink(m: MemberRow) {
    if (!armed(`pw:${m.identityId}`)) return;
    setMsg(null); setLink(null);
    try {
      const r = await api.post<{ token: string }>(`platform/tenants/${id}/members/${m.identityId}/password-reset`, {});
      setLink({ label: t("resetLink", { name: m.name }), url: `${location.origin}/${d!.defaultLocale}/reset#${r.token}` });
      await loadSide();
    } catch { setMsg({ err: tp("error") }); }
  }
  async function enterSupport() {
    setMsg(null);
    try {
      await api.post(`platform/tenants/${id}/support-session`, {});
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- recarga completa: a sessão muda
      location.assign(`/${locale}`); // recarrega: a sessão de suporte passa a valer
    } catch (x) { setMsg({ err: errText(x) }); }
  }
  async function deletion(schedule: boolean) {
    if (schedule && !armed("delete")) return;
    setMsg(null);
    try { await api.post(`platform/tenants/${id}/deletion`, { schedule }); fill(await api.get<Detail>(`platform/tenants/${id}`)); await loadSide(); }
    catch (x) { setMsg({ err: x instanceof ApiError && x.code === "not_suspended" ? t("danger.notSuspended") : errText(x) }); }
  }
  async function purge(e: FormEvent) {
    e.preventDefault(); setMsg(null);
    try { await api.post(`platform/tenants/${id}/purge`, { confirmName: purgeName }); router.replace("/platform"); }
    catch (x) {
      const code = x instanceof ApiError ? x.code : "";
      setMsg({ err: code === "name_mismatch" ? t("danger.nameMismatch") : code === "grace_period" ? t("danger.grace") : errText(x) });
    }
  }
  async function toggleStatus() {
    if (!armed("status")) return;
    setMsg(null);
    try {
      await api.post(`platform/tenants/${id}/${d!.status === "active" ? "suspend" : "reactivate"}`, {});
      fill(await api.get<Detail>(`platform/tenants/${id}`)); await loadSide();
    } catch { setMsg({ err: tp("error") }); }
  }

  const u = d.usage;
  const trialLeft = d.plan === "trial" && d.trialEndsAt ? Math.ceil((new Date(d.trialEndsAt).getTime() - nowMs) / DAY) : null;
  const meters = [
    { label: t("usage.users"), value: u.members, max: d.maxUsers, hint: u.openInvitations ? t("usage.invites", { n: u.openInvitations }) : null },
    { label: t("usage.aiToday"), value: u.aiRunsToday, max: d.modules.ai ? d.aiDailyRuns : 0, hint: d.modules.ai ? null : t("usage.aiOff") },
    { label: t("usage.openTickets"), value: u.openTickets, max: null, hint: t("usage.totalTickets", { n: u.tickets }) },
    { label: t("usage.clients"), value: u.clients, max: null, hint: null },
    { label: t("usage.hoursMonth"), value: u.hoursMonth, max: null, hint: null },
  ];
  const confirmCls = (k: string) => (confirm === k ? "border-ax-danger text-ax-danger" : "");

  return (
    <Page title={d.name} actions={<Link href="/platform" className={ghostBtn}>{t("back")}</Link>}>
      <PlatformTabs />
      <div className="mb-6 flex flex-wrap items-center gap-2 text-sm text-ax-muted">
        <span className={`rounded px-2 py-0.5 text-xs font-medium ${d.status === "active" ? "bg-ax-success/15 text-ax-success" : "bg-ax-danger/15 text-ax-danger"}`}>{tp(`status.${d.status}`)}</span>
        <PlanBadge plan={d.plan} trialEndsAt={d.trialEndsAt} />
        <span>{tp("since", { date: format.dateTime(new Date(d.createdAt), { dateStyle: "medium" }) })}</span>
        <span>· {d.slug}</span>
      </div>

      {msg && <p role={msg.err ? "alert" : "status"} className={`mb-4 text-sm ${msg.err ? "text-ax-danger" : "text-ax-success"}`}>{msg.err ?? msg.ok}</p>}
      {link && (
        <div className="mb-6 rounded-ax border border-ax-accent/40 bg-ax-accent/5 p-3 text-sm">
          <p className="mb-2">{link.label}</p>
          <input className={`${input} font-mono text-xs`} readOnly value={link.url} onFocus={(e) => e.target.select()} aria-label={link.label} />
          <p className="mt-2 text-xs text-ax-muted">{t("linkOnce")}</p>
        </div>
      )}

      <dl className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-5">
        {meters.map((m) => {
          const ratio = m.max ? Math.min(1, m.value / m.max) : null;
          return (
            <div key={m.label} className={`${card} p-4`}>
              <dt className="text-xs text-ax-muted">{m.label}</dt>
              <dd className="mt-1 text-2xl font-semibold tabular-nums">
                {format.number(m.value)}
                {m.max != null && <span className="text-sm font-normal text-ax-muted"> / {m.max === 0 ? "—" : format.number(m.max)}</span>}
              </dd>
              {ratio != null && (
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-ax-surface-2" role="meter" aria-valuemin={0} aria-valuemax={m.max!} aria-valuenow={m.value} aria-label={m.label}>
                  <div className={`h-full rounded-full ${ratio >= 1 ? "bg-ax-danger" : ratio >= 0.8 ? "bg-ax-warning" : "bg-ax-accent"}`} style={{ width: `${ratio * 100}%` }} />
                </div>
              )}
              {m.hint && <p className="mt-1 text-xs text-ax-muted">{m.hint}</p>}
            </div>
          );
        })}
      </dl>
      {trialLeft != null && (
        <p className={`mb-6 text-sm ${trialLeft < 0 ? "text-ax-danger" : trialLeft <= 7 ? "text-ax-warning" : "text-ax-muted"}`}>
          {trialLeft < 0 ? t("trialExpired") : t("trialLeft", { n: trialLeft })}
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title={t("plan.title")} lead={t("plan.lead")} id="plan">
          <form onSubmit={savePlan} className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-sm">{t("plan.plan")}
              <select className={input} value={plan.plan} onChange={(e) => choosePlan(e.target.value as Plan)}>
                {PLANS.map((p) => <option key={p} value={p}>{tp(`plans.${p}`)}</option>)}
              </select>
            </label>
            <label className="grid gap-1 text-sm">{t("plan.trialEndsAt")}
              <input className={input} type="date" value={plan.trialEndsAt} disabled={plan.plan !== "trial"} onChange={(e) => setPlan({ ...plan, trialEndsAt: e.target.value })} />
            </label>
            <label className="grid gap-1 text-sm">{t("plan.maxUsers")}
              <input className={input} type="number" min={1} inputMode="numeric" placeholder={t("plan.unlimited")} value={plan.maxUsers} onChange={(e) => setPlan({ ...plan, maxUsers: e.target.value })} />
            </label>
            <label className="grid gap-1 text-sm">{t("plan.aiDailyRuns")}
              <input className={input} type="number" min={0} inputMode="numeric" placeholder={t("plan.unlimited")} value={plan.aiDailyRuns} onChange={(e) => setPlan({ ...plan, aiDailyRuns: e.target.value })} />
            </label>
            <p className="text-xs text-ax-muted sm:col-span-2">{t("plan.hint")}</p>
            <div className="sm:col-span-2"><button className={btn} type="submit">{t("save")}</button></div>
          </form>
        </Card>

        <Card title={t("modules.title")} lead={t("modules.lead")} id="modules">
          <ul className="grid gap-2 sm:grid-cols-2">
            {MODULE_KEYS.map((k) => (
              <li key={k}>
                <label className="flex items-start gap-3 rounded-ax-sm border border-ax-border p-3 text-sm">
                  <input type="checkbox" className="mt-0.5 accent-[var(--ax-accent)]" checked={d.modules[k]}
                    onChange={(e) => save({ modules: { [k]: e.target.checked } }, t("modules.saved"))} />
                  <span><span className="font-medium">{t(`modules.${k}.name`)}</span><span className="block text-xs text-ax-muted">{t(`modules.${k}.desc`)}</span></span>
                </label>
              </li>
            ))}
          </ul>
        </Card>

        <Card title={t("data.title")} id="data">
          <form onSubmit={(e) => { e.preventDefault(); void save({ name: data.name.trim(), defaultLocale: data.defaultLocale, timezone: data.timezone.trim() }); }} className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-sm sm:col-span-2">{t("data.name")}<input className={input} value={data.name} minLength={2} required onChange={(e) => setData({ ...data, name: e.target.value })} /></label>
            <label className="grid gap-1 text-sm">{t("data.locale")}
              <select className={input} value={data.defaultLocale} onChange={(e) => setData({ ...data, defaultLocale: e.target.value })}>
                <option value="pt-BR">Português (Brasil)</option><option value="en">English</option><option value="es">Español</option>
              </select>
            </label>
            <label className="grid gap-1 text-sm">{t("data.timezone")}<input className={input} value={data.timezone} required onChange={(e) => setData({ ...data, timezone: e.target.value })} /></label>
            <div className="sm:col-span-2"><button className={btn} type="submit">{t("save")}</button></div>
          </form>
        </Card>

        <Card title={t("notes.title")} lead={t("notes.lead")} id="notes">
          <form onSubmit={(e) => { e.preventDefault(); void save({ notes: notes.trim() || null }); }}>
            <textarea className={`${input} min-h-28`} value={notes} maxLength={4000} onChange={(e) => setNotes(e.target.value)} aria-label={t("notes.title")} />
            <button className={`${btn} mt-3`} type="submit">{t("save")}</button>
          </form>
        </Card>
      </div>

      <div className="mt-6 grid gap-6">
        <Card title={t("members.title")} lead={t("members.lead")} id="members">
          {members.length === 0 ? <p className="text-sm text-ax-muted">{t("members.empty")}</p> : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs text-ax-muted"><tr>
                  <th className="py-2 pr-2 font-normal">{t("members.name")}</th><th className="px-2 py-2 font-normal">{t("members.role")}</th>
                  <th className="px-2 py-2 font-normal">{t("members.mfa")}</th><th className="px-2 py-2 font-normal">{t("members.lastLogin")}</th><th />
                </tr></thead>
                <tbody>
                  {members.map((m) => (
                    <tr key={m.identityId} className={`border-t border-ax-border ${m.active ? "" : "text-ax-muted"}`}>
                      <td className="py-2 pr-2"><div className="font-medium">{m.name}</div><div className="text-xs text-ax-muted">{m.email}{m.active ? "" : ` · ${t("members.inactive")}`}</div></td>
                      <td className="px-2 py-2">{tr(m.role)}</td>
                      <td className="px-2 py-2">{m.mfa ? tp("mfaOn") : <span className="text-ax-warning">{tp("mfaOff")}</span>}</td>
                      <td className="px-2 py-2 text-xs text-ax-muted">{m.lastLogin ? ago(m.lastLogin) : "—"}</td>
                      <td className="py-2 pl-2 text-right whitespace-nowrap">
                        {m.mfa && (
                          <button type="button" className={`${ghostBtn} mr-2 ${confirmCls(`mfa:${m.identityId}`)}`} onClick={() => resetMfa(m)} onBlur={() => setConfirm(null)}>
                            {confirm === `mfa:${m.identityId}` ? tp("confirm") : t("members.resetMfa")}
                          </button>
                        )}
                        <button type="button" className={`${ghostBtn} ${confirmCls(`pw:${m.identityId}`)}`} onClick={() => passwordLink(m)} onBlur={() => setConfirm(null)}>
                          {confirm === `pw:${m.identityId}` ? tp("confirm") : t("members.resetPassword")}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card title={t("invites.title")} lead={t("invites.lead")} id="invites">
          <form onSubmit={createInvite} className="flex flex-wrap items-end gap-3">
            <label className="grid min-w-56 flex-1 gap-1 text-sm">{t("invites.email")}<input className={input} type="email" required value={inv.email} onChange={(e) => setInv({ ...inv, email: e.target.value })} /></label>
            <label className="grid gap-1 text-sm">{t("invites.role")}
              <select className={input} value={inv.role} onChange={(e) => setInv({ ...inv, role: e.target.value as Role })}>
                {ROLES.map((r) => <option key={r} value={r}>{tr(r)}</option>)}
              </select>
            </label>
            <button className={btn} type="submit">{t("invites.submit")}</button>
          </form>
          {invites.length > 0 && (
            <ul className="mt-4 divide-y divide-ax-border text-sm">
              {invites.map((i) => (
                <li key={i.id} className="flex flex-wrap justify-between gap-2 py-2">
                  <span>{i.email} · {tr(i.role)}</span>
                  <span className="text-xs text-ax-muted">{t("invites.expires", { date: format.dateTime(new Date(i.expiresAt), { dateStyle: "medium" }) })}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title={t("audit.title")} lead={t("audit.lead")} id="audit">
          {audit.length === 0 ? <p className="text-sm text-ax-muted">{t("audit.empty")}</p> : (
            <ol className="max-h-96 divide-y divide-ax-border overflow-y-auto text-sm">
              {audit.map((a) => (
                <li key={a.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
                  <span>
                    <code className="text-xs">{a.action}</code>
                    {a.metadata?.platform && <span className="ml-2 rounded bg-ax-accent/15 px-1.5 py-0.5 text-[11px] text-ax-accent">{t("audit.operator")}</span>}
                  </span>
                  <span className="text-xs text-ax-muted">{a.actorName ?? t(`audit.actor.${a.actorType === "agent" ? "agent" : "system"}`)} · {ago(a.at)}</span>
                </li>
              ))}
            </ol>
          )}
        </Card>

        <Card title={t("support.title")} lead={t("support.lead")} id="support">
          {d.support ? (
            <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
              <p>{t("support.granted", { name: d.support.grantedBy, date: format.dateTime(new Date(d.support.expiresAt), { dateStyle: "short", timeStyle: "short" }) })}
                {d.support.reason && <span className="block text-xs text-ax-muted">{d.support.reason}</span>}</p>
              <button type="button" className={btn} onClick={enterSupport}>{t("support.enter")}</button>
            </div>
          ) : <p className="text-sm text-ax-muted">{t("support.none")}</p>}
        </Card>

        <Card title={t("danger.title")} lead={t(d.status === "active" ? "danger.suspendLead" : "danger.reactivateLead")} id="danger">
          <div className="flex flex-wrap gap-2">
            <button type="button" className={`${ghostBtn} ${confirmCls("status")}`} onClick={toggleStatus} onBlur={() => setConfirm(null)}>
              {confirm === "status" ? tp("confirm") : d.status === "active" ? tp("suspend") : tp("reactivate")}
            </button>
            {d.status === "suspended" && !d.lifecycle.deletionRequestedAt && (
              <button type="button" className={`${ghostBtn} border-ax-danger/50 text-ax-danger ${confirmCls("delete")}`} onClick={() => deletion(true)} onBlur={() => setConfirm(null)}>
                {confirm === "delete" ? tp("confirm") : t("danger.schedule")}
              </button>
            )}
          </div>
          {d.lifecycle.deletionRequestedAt && (
            <div className="mt-4 rounded-ax border border-ax-danger/40 bg-ax-danger/5 p-4 text-sm">
              <p>{t("danger.scheduled", { name: d.lifecycle.deletionRequestedBy ?? "—", date: format.dateTime(new Date(d.lifecycle.deletionRequestedAt), { dateStyle: "medium" }),
                after: format.dateTime(new Date(d.lifecycle.purgeAfter!), { dateStyle: "medium" }) })}</p>
              <button type="button" className={`${ghostBtn} mt-3`} onClick={() => deletion(false)}>{t("danger.cancel")}</button>
              {new Date(d.lifecycle.purgeAfter!).getTime() <= nowMs && me.platformRole === "owner" && (
                <form onSubmit={purge} className="mt-4 flex flex-wrap items-end gap-3">
                  <label className="grid min-w-64 flex-1 gap-1">{t("danger.typeName", { name: d.name })}
                    <input className={input} value={purgeName} onChange={(e) => setPurgeName(e.target.value)} autoComplete="off" /></label>
                  <button type="submit" className="rounded-ax bg-ax-danger px-3 py-2 text-sm font-medium text-white disabled:opacity-50" disabled={purgeName !== d.name}>{t("danger.purge")}</button>
                </form>
              )}
            </div>
          )}
        </Card>
      </div>
    </Page>
  );
}

export function PlanBadge({ plan, trialEndsAt }: { plan: Plan; trialEndsAt: string | null }) {
  const tp = useTranslations("platform");
  const now = useNow({ updateInterval: 60_000 });
  const expired = plan === "trial" && !!trialEndsAt && new Date(trialEndsAt).getTime() < now.getTime();
  const tone = expired ? "bg-ax-danger/15 text-ax-danger" : plan === "trial" ? "bg-ax-warning/15 text-ax-warning" : "bg-ax-accent/15 text-ax-accent";
  return <span className={`rounded px-2 py-0.5 text-xs font-medium ${tone}`}>{expired ? tp("trialExpiredBadge") : tp(`plans.${plan}`)}</span>;
}
