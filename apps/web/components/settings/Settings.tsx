"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import QRCode from "qrcode";
import { useMe } from "@/components/desk/AppShell";
import { ApiTokens } from "./ApiTokens";
import { Privacy } from "./Privacy";
import { btn, card, Empty, ghostBtn, input, Page } from "@/components/desk/ui";
import { copyText } from "@/lib/copy";
import {
  api, ApiError, PRIORITIES, ROLES,
  TRIAGE_MODES, type Category, type Invitation, type Member, type Person, type Role, type Team, type TenantInfo,
} from "@/lib/desk/api";

type Tab = "profile" | "organization" | "members" | "teams" | "categories" | "api" | "privacy";
const MANAGERS: Role[] = ["admin", "manager"];
const LOCALES = ["pt-BR", "en", "es"] as const;

/** Configurações: meu perfil, organização, pessoas e convites, times e categorias. Cada aba aparece só para quem pode usá-la. */
export function Settings() {
  const t = useTranslations("settings");
  const me = useMe();
  const role = me.role ?? "requester";
  const tabs: Tab[] = ["profile"];
  if (role === "admin") tabs.push("organization");
  if (MANAGERS.includes(role)) tabs.push("members");
  if (role !== "requester") tabs.push("teams", "categories");
  if (role === "admin") tabs.push("api", "privacy");
  const [tab, setTab] = useState<Tab>("profile");

  return (
    <Page title={t("title")}>
      <div role="tablist" aria-label={t("title")} className="mb-6 flex flex-wrap gap-1 border-b border-ax-border">
        {tabs.map((k) => (
          <button key={k} role="tab" type="button" aria-selected={tab === k} onClick={() => setTab(k)}
            className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === k ? "border-ax-accent font-medium" : "border-transparent text-ax-muted hover:text-ax-text"}`}>
            {t(`tabs.${k}`)}
          </button>
        ))}
      </div>
      <div role="tabpanel">
        {tab === "profile" && <Profile />}
        {tab === "organization" && <Organization />}
        {tab === "members" && <Members />}
        {tab === "teams" && <Teams canEdit={role !== "technician"} />}
        {tab === "categories" && <Categories canEdit={role !== "technician"} />}
        {tab === "api" && <ApiTokens />}
        {tab === "privacy" && <Privacy />}
      </div>
    </Page>
  );
}

function Section({ title, lead, children }: { title: string; lead?: string; children: ReactNode }) {
  return (
    <section className={`${card} mb-6 p-5`}>
      <h2 className="text-base font-semibold">{title}</h2>
      {lead && <p className="mt-1 text-sm text-ax-muted">{lead}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Status({ ok, err }: { ok?: string | null; err?: string | null }) {
  if (err) return <p role="alert" className="text-sm text-ax-danger">{err}</p>;
  if (ok) return <p role="status" className="text-sm text-ax-success">{ok}</p>;
  return null;
}

const field = "grid gap-1 text-sm";

// ---------------- Meu perfil ----------------
function Profile() {
  const t = useTranslations("settings.profile");
  const me = useMe();
  const [name, setName] = useState(me.identity.name);
  const [locale, setLocale] = useState(me.identity.locale ?? "pt-BR");
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  const [pwd, setPwd] = useState({ current: "", next: "" });
  const [pmsg, setPmsg] = useState<{ ok?: string; err?: string }>({});
  const [busy, setBusy] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault(); setMsg({});
    try { await api.patch("auth/me", { name: name.trim(), locale }); setMsg({ ok: t("saved") }); }
    catch { setMsg({ err: t("error") }); }
  }
  async function changePassword(e: FormEvent) {
    e.preventDefault(); setPmsg({});
    if (pwd.next.length < 12) return setPmsg({ err: t("passwordShort", { min: 12 }) });
    setBusy(true);
    try {
      await api.post("auth/password", { currentPassword: pwd.current, newPassword: pwd.next });
      setPwd({ current: "", next: "" }); setPmsg({ ok: t("passwordChanged") });
    } catch (x) {
      setPmsg({ err: x instanceof ApiError && x.status === 401 ? t("passwordWrong") : x instanceof ApiError && x.status === 429 ? t("tooMany") : t("error") });
    }
    setBusy(false);
  }

  return (
    <>
      <Section title={t("title")} lead={me.identity.email}>
        <form onSubmit={save} className="grid max-w-md gap-4">
          <label className={field}>{t("name")}<input className={input} value={name} onChange={(e) => setName(e.target.value)} minLength={2} required autoComplete="name" /></label>
          <label className={field}>{t("language")}
            <select className={input} value={locale} onChange={(e) => setLocale(e.target.value)}>
              {LOCALES.map((l) => <option key={l} value={l}>{t(`locales.${l}`)}</option>)}
            </select>
          </label>
          <div className="flex items-center gap-3"><button className={btn} type="submit">{t("save")}</button><Status ok={msg.ok} err={msg.err} /></div>
        </form>
      </Section>
      <Section title={t("passwordTitle")} lead={t("passwordLead")}>
        <form onSubmit={changePassword} className="grid max-w-md gap-4">
          <label className={field}>{t("currentPassword")}<input className={input} type="password" autoComplete="current-password" value={pwd.current} onChange={(e) => setPwd((s) => ({ ...s, current: e.target.value }))} required /></label>
          <label className={field}>{t("newPassword")}<input className={input} type="password" autoComplete="new-password" value={pwd.next} onChange={(e) => setPwd((s) => ({ ...s, next: e.target.value }))} required /></label>
          <div className="flex items-center gap-3"><button className={btn} type="submit" disabled={busy}>{t("changePassword")}</button><Status ok={pmsg.ok} err={pmsg.err} /></div>
        </form>
      </Section>
      <Mfa />
    </>
  );
}
// ---------------- MFA ----------------
type MfaStep =
  | { k: "off" } | { k: "password" } | { k: "scan"; secret: string; qr: string }
  | { k: "codes"; codes: string[] } | { k: "on" } | { k: "disable" };

function Mfa() {
  const t = useTranslations("settings.mfa");
  const me = useMe();
  const [step, setStep] = useState<MfaStep>(me.identity.mfaEnabled ? { k: "on" } : { k: "off" });
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const errorText = (x: unknown) => {
    const c = x instanceof ApiError ? x.code : "";
    if (c === "invalid_credentials") return t("wrongPassword");
    if (c === "invalid_code") return t("wrongCode");
    if (c === "mfa_unavailable") return t("unavailable");
    if (x instanceof ApiError && x.status === 429) return t("tooMany");
    return t("error");
  };
  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setErr(null);
    try { await fn(); } catch (x) { setErr(errorText(x)); }
    setBusy(false);
  };

  const start = (e: FormEvent) => { e.preventDefault(); void run(async () => {
    const r = await api.post<{ secret: string; otpauthUrl: string }>("auth/mfa/setup", { password });
    setPassword(""); setCode("");
    setStep({ k: "scan", secret: r.secret, qr: await QRCode.toDataURL(r.otpauthUrl, { margin: 1, width: 200 }) });
  }); };
  const confirm = (e: FormEvent) => { e.preventDefault(); void run(async () => {
    const r = await api.post<{ recoveryCodes: string[] }>("auth/mfa/enable", { code: code.trim() });
    setCode(""); setStep({ k: "codes", codes: r.recoveryCodes });
  }); };
  const disable = (e: FormEvent) => { e.preventDefault(); void run(async () => {
    await api.post("auth/mfa/disable", { password, code: code.trim() });
    setPassword(""); setCode(""); setStep({ k: "off" });
  }); };
  const download = (codes: string[]) => {
    const url = URL.createObjectURL(new Blob([`AXION · ${me.identity.email}\n\n${codes.join("\n")}\n`], { type: "text/plain" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: "axion-recovery-codes.txt" });
    a.click(); URL.revokeObjectURL(url);
  };

  const pwdField = (
    <label className={field}>{t("password")}<input className={input} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
  );
  return (
    <Section title={t("title")} lead={t("lead")}>
      {step.k === "off" && (
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm text-ax-muted">{t("statusOff")}</span>
          <button className={btn} type="button" onClick={() => setStep({ k: "password" })}>{t("enable")}</button>
        </div>
      )}
      {step.k === "password" && (
        <form onSubmit={start} className="grid max-w-md gap-4">
          <p className="text-sm">{t("confirmPassword")}</p>
          {pwdField}
          <div className="flex gap-2"><button className={btn} type="submit" disabled={busy}>{t("continue")}</button><button className={ghostBtn} type="button" onClick={() => setStep({ k: "off" })}>{t("cancel")}</button></div>
        </form>
      )}
      {step.k === "scan" && (
        <form onSubmit={confirm} className="grid gap-4 md:grid-cols-[auto_1fr] md:items-start">
          {/* eslint-disable-next-line @next/next/no-img-element -- QR gerado localmente (data URL) */}
          <img src={step.qr} alt={t("qrAlt")} width={200} height={200} className="rounded-ax bg-white p-2" />
          <div className="grid max-w-md gap-4">
            <p className="text-sm">{t("scan")}</p>
            <p className="text-xs text-ax-muted">{t("manual")} <code className="break-all rounded bg-ax-surface-2 px-1 py-0.5 font-mono text-ax-text">{step.secret}</code></p>
            <label className={field}>{t("code")}<input className={input} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} required /></label>
            <div className="flex gap-2"><button className={btn} type="submit" disabled={busy || code.length !== 6}>{t("activate")}</button><button className={ghostBtn} type="button" onClick={() => setStep({ k: "off" })}>{t("cancel")}</button></div>
          </div>
        </form>
      )}
      {step.k === "codes" && (
        <div className="grid max-w-lg gap-4">
          <p className="text-sm font-medium text-ax-success">{t("enabledNow")}</p>
          <p className="text-sm">{t("codesLead")}</p>
          <ul className="grid grid-cols-2 gap-2 rounded-ax border border-ax-border bg-ax-bg p-4 font-mono text-sm">
            {step.codes.map((c) => <li key={c}>{c}</li>)}
          </ul>
          <div className="flex gap-2">
            <button className={ghostBtn} type="button" onClick={() => download(step.codes)}>{t("download")}</button>
            <button className={btn} type="button" onClick={() => setStep({ k: "on" })}>{t("done")}</button>
          </div>
        </div>
      )}
      {step.k === "on" && (
        <div className="flex flex-wrap items-center gap-3">
          <span className="rounded bg-ax-success/15 px-2 py-0.5 text-xs font-medium text-ax-success">{t("statusOn")}</span>
          <button className={ghostBtn} type="button" onClick={() => setStep({ k: "disable" })}>{t("disable")}</button>
        </div>
      )}
      {step.k === "disable" && (
        <form onSubmit={disable} className="grid max-w-md gap-4">
          <p className="text-sm">{t("disableLead")}</p>
          {pwdField}
          <label className={field}>{t("codeOrRecovery")}<input className={input} autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} required /></label>
          <div className="flex gap-2"><button className={btn} type="submit" disabled={busy}>{t("disable")}</button><button className={ghostBtn} type="button" onClick={() => setStep({ k: "on" })}>{t("cancel")}</button></div>
        </form>
      )}
      {err && <div className="mt-3"><Status err={err} /></div>}
    </Section>
  );
}


// ---------------- Organização ----------------
function Organization() {
  const t = useTranslations("settings.organization");
  const tl = useTranslations("settings.profile.locales");
  const [org, setOrg] = useState<TenantInfo | null>(null);
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});

  useEffect(() => {
    let alive = true;
    api.get<TenantInfo>("tenant").then((o) => alive && setOrg(o), () => alive && setMsg({ err: t("error") }));
    return () => { alive = false; };
  }, [t]);

  async function save(e: FormEvent) {
    e.preventDefault(); if (!org) return; setMsg({});
    try {
      setOrg(await api.patch<TenantInfo>("tenant", { name: org.name.trim(), defaultLocale: org.defaultLocale, timezone: org.timezone, currency: org.currency.toUpperCase(), aiTriageMode: org.aiTriageMode }));
      setMsg({ ok: t("saved") });
    } catch (x) { setMsg({ err: x instanceof ApiError && x.status === 400 ? t("invalid") : t("error") }); }
  }

  if (!org) return <Status err={msg.err} />;
  const set = (k: keyof TenantInfo) => (e: { target: { value: string } }) => setOrg({ ...org, [k]: e.target.value });
  return (
    <Section title={t("title")} lead={t("lead")}>
      <form onSubmit={save} className="grid max-w-md gap-4">
        <label className={field}>{t("name")}<input className={input} value={org.name} onChange={set("name")} minLength={2} required /></label>
        <label className={field}>{t("defaultLocale")}
          <select className={input} value={org.defaultLocale} onChange={set("defaultLocale")}>
            {LOCALES.map((l) => <option key={l} value={l}>{tl(l)}</option>)}
          </select>
        </label>
        <label className={field}>{t("timezone")}<input className={input} value={org.timezone} onChange={set("timezone")} placeholder="America/Sao_Paulo" required /></label>
        <label className={field}>{t("currency")}<input className={input} value={org.currency} onChange={set("currency")} maxLength={3} pattern="[A-Za-z]{3}" required /></label>
        <fieldset className="grid gap-2 text-sm">
          <legend className="mb-1">{t("triage.title")}</legend>
          {TRIAGE_MODES.map((m) => (
            <label key={m} className="flex items-start gap-2">
              <input type="radio" name="aiTriageMode" className="mt-1 accent-ax-accent" checked={org.aiTriageMode === m} onChange={() => setOrg({ ...org, aiTriageMode: m })} />
              <span>{t(`triage.${m}`)}<span className="block text-xs text-ax-muted">{t(`triage.${m}Hint`)}</span></span>
            </label>
          ))}
        </fieldset>
        <div className="flex items-center gap-3"><button className={btn} type="submit">{t("save")}</button><Status ok={msg.ok} err={msg.err} /></div>
      </form>
    </Section>
  );
}

// ---------------- Pessoas e convites ----------------
function Members() {
  const t = useTranslations("settings.members");
  const tr = useTranslations("settings.roles");
  const format = useFormatter();
  const me = useMe();
  const [members, setMembers] = useState<Member[] | null>(null);
  const [invites, setInvites] = useState<Invitation[]>([]);
  const [form, setForm] = useState<{ email: string; role: Role }>({ email: "", role: "technician" });
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});

  const refresh = useCallback(() => Promise.all([
    api.get<Member[]>("team/members"), api.get<Invitation[]>("team/invitations"),
  ]).then(([m, i]) => { setMembers(m); setInvites(i); }, () => setMsg({ err: t("error") })), [t]);
  useEffect(() => {
    let alive = true;
    Promise.all([api.get<Member[]>("team/members"), api.get<Invitation[]>("team/invitations")])
      .then(([m, i]) => { if (alive) { setMembers(m); setInvites(i); } }, () => alive && setMsg({ err: t("error") }));
    return () => { alive = false; };
  }, [t]);

  const errorText = (x: unknown) => {
    const code = x instanceof ApiError ? x.code : "";
    if (code === "last_admin") return t("lastAdmin");
    if (code === "already_member") return t("alreadyMember");
    if (code === "forbidden_role") return t("forbiddenRole");
    if (code === "duplicate") return t("duplicateInvite");
    if (code === "user_limit") return t("userLimit", { n: (x as ApiError).body && typeof (x as ApiError).body === "object" ? Number(((x as ApiError).body as { limit?: number }).limit ?? 0) : 0 });
    return t("error");
  };

  async function invite(e: FormEvent) {
    e.preventDefault(); setMsg({}); setLink(null); setCopied(false);
    try {
      const inv = await api.post<Invitation>("team/invitations", { email: form.email.trim(), role: form.role });
      setLink(`${location.origin}${location.pathname.replace(/\/settings.*$/, "")}/invite#${inv.token}`);
      setForm((f) => ({ ...f, email: "" }));
      await refresh();
    } catch (x) { setMsg({ err: errorText(x) }); }
  }
  async function update(m: Member, patch: { role?: Role; active?: boolean }) {
    setMsg({});
    try { await api.patch(`team/members/${m.identityId}`, patch); await refresh(); setMsg({ ok: t("updated") }); }
    catch (x) { setMsg({ err: errorText(x) }); }
  }
  async function revoke(id: string) {
    try { await api.del(`team/invitations/${id}`); await refresh(); } catch (x) { setMsg({ err: errorText(x) }); }
  }
  async function copy() {
    if (!link) return;
    if (await copyText(link)) setCopied(true); // senão o link continua visível para copiar à mão
  }

  const assignable = me.role === "admin" ? ROLES : ROLES.filter((r) => r !== "admin");
  return (
    <>
      <Section title={t("inviteTitle")} lead={t("inviteLead")}>
        <form onSubmit={invite} className="flex flex-wrap items-end gap-3">
          <label className={`${field} min-w-64 flex-1`}>{t("email")}
            <input className={input} type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          </label>
          <label className={field}>{t("role")}
            <select className={input} value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}>
              {assignable.map((r) => <option key={r} value={r}>{tr(r)}</option>)}
            </select>
          </label>
          <button className={btn} type="submit">{t("invite")}</button>
        </form>
        {link && (
          <div className="mt-4 rounded-ax border border-ax-accent/40 bg-ax-accent/5 p-3 text-sm">
            <p className="mb-2">{t("linkReady")}</p>
            <div className="flex gap-2">
              <input className={`${input} font-mono text-xs`} readOnly value={link} onFocus={(e) => e.target.select()} aria-label={t("link")} />
              <button className={ghostBtn} type="button" onClick={copy}>{copied ? t("copied") : t("copy")}</button>
            </div>
            <p className="mt-2 text-xs text-ax-muted">{t("linkOnce")}</p>
          </div>
        )}
        {invites.length > 0 && (
          <ul className="mt-4 divide-y divide-ax-border text-sm">
            {invites.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>{i.email} · <span className="text-ax-muted">{tr(i.role)}</span></span>
                <span className="flex items-center gap-3 text-xs text-ax-muted">
                  {t("expires", { when: format.dateTime(new Date(i.expiresAt), { dateStyle: "short" }) })}
                  <button className="text-ax-danger hover:underline" type="button" onClick={() => revoke(i.id)}>{t("revoke")}</button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title={t("title")}>
        <Status ok={msg.ok} err={msg.err} />
        {members === null ? null : members.length === 0 ? <Empty>{t("empty")}</Empty> : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-ax-muted">
                <tr><th className="py-2 font-normal">{t("name")}</th><th className="py-2 font-normal">{t("role")}</th><th className="py-2 font-normal">{t("mfa")}</th><th className="py-2 font-normal">{t("status")}</th><th /></tr>
              </thead>
              <tbody>
                {members.map((m) => {
                  const self = m.identityId === me.identity.id;
                  const locked = self || (m.role === "admin" && me.role !== "admin");
                  return (
                    <tr key={m.identityId} className={`border-t border-ax-border ${m.deactivatedAt ? "opacity-60" : ""}`}>
                      <td className="py-2"><div className="font-medium">{m.name}{self && <span className="ml-1 text-xs text-ax-muted">({t("you")})</span>}</div><div className="text-xs text-ax-muted">{m.email}</div></td>
                      <td className="py-2">
                        <select className={input.replace("w-full", "w-auto")} value={m.role} disabled={locked} aria-label={t("roleOf", { name: m.name })}
                          onChange={(e) => update(m, { role: e.target.value as Role })}>
                          {(locked ? ROLES : assignable).map((r) => <option key={r} value={r}>{tr(r)}</option>)}
                        </select>
                      </td>
                      <td className="py-2 text-xs">{m.mfa ? t("mfaOn") : <span className="text-ax-muted">{t("mfaOff")}</span>}</td>
                      <td className="py-2 text-xs">{m.deactivatedAt ? t("inactive") : t("active")}</td>
                      <td className="py-2 text-right">
                        {!locked && (
                          <button className={ghostBtn} type="button" onClick={() => update(m, { active: !!m.deactivatedAt })}>
                            {m.deactivatedAt ? t("reactivate") : t("deactivate")}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </>
  );
}

// ---------------- Times ----------------
function Teams({ canEdit }: { canEdit: boolean }) {
  const t = useTranslations("settings.teams");
  const [teams, setTeams] = useState<Team[] | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [edit, setEdit] = useState<{ id?: string; name: string; description: string; memberIds: string[]; leadIds: string[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(() => api.get<Team[]>("teams").then(setTeams, () => setErr(t("error"))), [t]);
  useEffect(() => {
    let alive = true;
    Promise.all([api.get<Team[]>("teams"), api.get<Person[]>("people")])
      .then(([tm, p]) => { if (alive) { setTeams(tm); setPeople(p); } }, () => alive && setErr(t("error")));
    return () => { alive = false; };
  }, [t]);

  async function save(e: FormEvent) {
    e.preventDefault(); if (!edit) return; setErr(null);
    const body = { name: edit.name.trim(), description: edit.description.trim() || null, memberIds: edit.memberIds, leadIds: edit.leadIds.filter((x) => edit.memberIds.includes(x)) };
    try {
      if (edit.id) await api.put(`teams/${edit.id}`, body); else await api.post("teams", body);
      setEdit(null); await load();
    } catch (x) { setErr(x instanceof ApiError && x.code === "duplicate" ? t("duplicate") : t("error")); }
  }
  const toggle = (k: "memberIds" | "leadIds", id: string) =>
    setEdit((s) => s && { ...s, [k]: s[k].includes(id) ? s[k].filter((x) => x !== id) : [...s[k], id] });
  const nameOf = (id: string) => people.find((p) => p.identityId === id)?.name ?? "—";

  return (
    <Section title={t("title")} lead={t("lead")}>
      {canEdit && !edit && <button className={`${btn} mb-4`} type="button" onClick={() => setEdit({ name: "", description: "", memberIds: [], leadIds: [] })}>{t("new")}</button>}
      {err && <Status err={err} />}
      {edit && (
        <form onSubmit={save} className="mb-6 grid gap-4 rounded-ax border border-ax-border p-4">
          <label className={field}>{t("name")}<input className={input} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} required /></label>
          <label className={field}>{t("description")}<input className={input} value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></label>
          <fieldset className="text-sm">
            <legend className="mb-2">{t("members")}</legend>
            <ul className="grid gap-1 sm:grid-cols-2">
              {people.filter((p) => p.role !== "requester").map((p) => (
                <li key={p.identityId} className="flex items-center justify-between gap-2 rounded px-2 py-1 hover:bg-ax-surface-2">
                  <label className="flex items-center gap-2"><input type="checkbox" checked={edit.memberIds.includes(p.identityId)} onChange={() => toggle("memberIds", p.identityId)} />{p.name}</label>
                  {edit.memberIds.includes(p.identityId) && (
                    <label className="flex items-center gap-1 text-xs text-ax-muted"><input type="checkbox" checked={edit.leadIds.includes(p.identityId)} onChange={() => toggle("leadIds", p.identityId)} />{t("lead_")}</label>
                  )}
                </li>
              ))}
            </ul>
          </fieldset>
          <div className="flex gap-2"><button className={btn} type="submit">{t("save")}</button><button className={ghostBtn} type="button" onClick={() => setEdit(null)}>{t("cancel")}</button></div>
        </form>
      )}
      {teams === null ? null : teams.length === 0 ? <Empty>{t("empty")}</Empty> : (
        <ul className="grid gap-3 md:grid-cols-2">
          {teams.map((tm) => (
            <li key={tm.id} className="rounded-ax border border-ax-border p-4 text-sm">
              <div className="flex items-start justify-between gap-2">
                <div><b>{tm.name}</b>{tm.description && <p className="text-xs text-ax-muted">{tm.description}</p>}</div>
                {canEdit && <button className="text-xs text-ax-accent hover:underline" type="button"
                  onClick={() => setEdit({ id: tm.id, name: tm.name, description: tm.description ?? "", memberIds: tm.members.map((m) => m.identityId), leadIds: tm.members.filter((m) => m.isLead).map((m) => m.identityId) })}>{t("edit")}</button>}
              </div>
              <p className="mt-2 text-xs text-ax-muted">
                {tm.members.length === 0 ? t("noMembers") : tm.members.map((m) => `${nameOf(m.identityId)}${m.isLead ? ` (${t("lead_")})` : ""}`).join(", ")}
              </p>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

// ---------------- Categorias ----------------
function Categories({ canEdit }: { canEdit: boolean }) {
  const t = useTranslations("settings.categories");
  const tp = useTranslations("desk.priority");
  const [cats, setCats] = useState<Category[] | null>(null);
  const [teams, setTeams] = useState<Team[]>([]);
  const [edit, setEdit] = useState<{ id?: string; name: string; parentId: string; defaultTeamId: string; defaultPriority: string; active: boolean } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(() => api.get<Category[]>("categories").then(setCats, () => setErr(t("error"))), [t]);
  useEffect(() => {
    let alive = true;
    Promise.all([api.get<Category[]>("categories"), api.get<Team[]>("teams")])
      .then(([c, tm]) => { if (alive) { setCats(c); setTeams(tm); } }, () => alive && setErr(t("error")));
    return () => { alive = false; };
  }, [t]);

  async function save(e: FormEvent) {
    e.preventDefault(); if (!edit) return; setErr(null);
    const body = { name: edit.name.trim(), parentId: edit.parentId || null, defaultTeamId: edit.defaultTeamId || null, defaultPriority: edit.defaultPriority || null, active: edit.active };
    try {
      if (edit.id) await api.put(`categories/${edit.id}`, body); else await api.post("categories", body);
      setEdit(null); await load();
    } catch (x) { setErr(x instanceof ApiError && x.code === "duplicate" ? t("duplicate") : t("error")); }
  }

  const nameOf = (id: string | null) => cats?.find((c) => c.id === id)?.name;
  const teamOf = (id: string | null) => teams.find((x) => x.id === id)?.name;
  return (
    <Section title={t("title")} lead={t("lead")}>
      {canEdit && !edit && <button className={`${btn} mb-4`} type="button" onClick={() => setEdit({ name: "", parentId: "", defaultTeamId: "", defaultPriority: "", active: true })}>{t("new")}</button>}
      {err && <Status err={err} />}
      {edit && (
        <form onSubmit={save} className="mb-6 grid gap-4 rounded-ax border border-ax-border p-4 sm:grid-cols-2">
          <label className={field}>{t("name")}<input className={input} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} required /></label>
          <label className={field}>{t("parent")}
            <select className={input} value={edit.parentId} onChange={(e) => setEdit({ ...edit, parentId: e.target.value })}>
              <option value="">{t("none")}</option>
              {cats?.filter((c) => c.id !== edit.id).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <label className={field}>{t("team")}
            <select className={input} value={edit.defaultTeamId} onChange={(e) => setEdit({ ...edit, defaultTeamId: e.target.value })}>
              <option value="">{t("none")}</option>
              {teams.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          </label>
          <label className={field}>{t("priority")}
            <select className={input} value={edit.defaultPriority} onChange={(e) => setEdit({ ...edit, defaultPriority: e.target.value })}>
              <option value="">{t("none")}</option>
              {PRIORITIES.map((p) => <option key={p} value={p}>{tp(p)}</option>)}
            </select>
          </label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={edit.active} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} />{t("active")}</label>
          <div className="flex gap-2 sm:col-span-2"><button className={btn} type="submit">{t("save")}</button><button className={ghostBtn} type="button" onClick={() => setEdit(null)}>{t("cancel")}</button></div>
        </form>
      )}
      {cats === null ? null : cats.length === 0 ? <Empty>{t("empty")}</Empty> : (
        <table className="w-full text-left text-sm">
          <thead className="text-xs text-ax-muted">
            <tr><th className="py-2 font-normal">{t("name")}</th><th className="py-2 font-normal">{t("team")}</th><th className="py-2 font-normal">{t("priority")}</th><th /></tr>
          </thead>
          <tbody>
            {cats.map((c) => (
              <tr key={c.id} className={`border-t border-ax-border ${c.active ? "" : "opacity-60"}`}>
                <td className="py-2">{c.parentId && <span className="text-ax-muted">{nameOf(c.parentId)} › </span>}{c.name}</td>
                <td className="py-2 text-ax-muted">{teamOf(c.defaultTeamId) ?? "—"}</td>
                <td className="py-2 text-ax-muted">{c.defaultPriority ? tp(c.defaultPriority) : "—"}</td>
                <td className="py-2 text-right">{canEdit && <button className="text-xs text-ax-accent hover:underline" type="button"
                  onClick={() => setEdit({ id: c.id, name: c.name, parentId: c.parentId ?? "", defaultTeamId: c.defaultTeamId ?? "", defaultPriority: c.defaultPriority ?? "", active: c.active })}>{t("edit")}</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Section>
  );
}
