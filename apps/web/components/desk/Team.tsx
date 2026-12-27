"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Section, Status } from "@/components/settings/Settings";
import { copyText } from "@/lib/copy";
import { api, ApiError, ROLES, type Invitation, type Member, type Role } from "@/lib/desk/api";
import { useMe } from "./AppShell";
import { btn, Empty, ghostBtn, input } from "./ui";

const field = "grid gap-1 text-sm";
const staffOnly = <T extends { role: Role }>(rows: T[]) => rows.filter((r) => r.role !== "requester");

/** Equipe da organização: convite, papel, MFA e acesso. Solicitantes ficam na outra aba. */
export function TeamMembers() {
  const t = useTranslations("desk.people.team");
  const tr = useTranslations("settings.roles");
  const format = useFormatter();
  const me = useMe();
  const [members, setMembers] = useState<Member[] | null>(null);
  const [invites, setInvites] = useState<Invitation[]>([]);
  const [form, setForm] = useState<{ email: string; role: Role }>({ email: "", role: "technician" });
  const [link, setLink] = useState<string | null>(null);
  const [emailed, setEmailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});

  const refresh = useCallback(() => Promise.all([
    api.get<Member[]>("team/members"), api.get<Invitation[]>("team/invitations"),
  ]).then(([m, i]) => { setMembers(staffOnly(m)); setInvites(staffOnly(i)); }, () => setMsg({ err: t("error") })), [t]);
  useEffect(() => {
    let alive = true;
    Promise.all([api.get<Member[]>("team/members"), api.get<Invitation[]>("team/invitations")])
      .then(([m, i]) => { if (alive) { setMembers(staffOnly(m)); setInvites(staffOnly(i)); } }, () => alive && setMsg({ err: t("error") }));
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
      const inv = await api.post<Invitation & { emailed?: boolean }>("team/invitations", { email: form.email.trim(), role: form.role });
      setLink(`${location.origin}${location.pathname.replace(/\/contacts.*$/, "")}/invite#${inv.token}`);
      setForm((f) => ({ ...f, email: "" }));
      setEmailed(!!inv.emailed);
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
              {assignable.filter((r) => r !== "requester").map((r) => <option key={r} value={r}>{tr(r)}</option>)}
            </select>
          </label>
          <button className={btn} type="submit">{t("invite")}</button>
        </form>
        {link && (
          <div className="mt-4 rounded-ax border border-ax-accent/40 bg-ax-accent/5 p-3 text-sm">
            <p className="mb-2">{emailed ? t("emailed") : t("linkReady")}</p>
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
