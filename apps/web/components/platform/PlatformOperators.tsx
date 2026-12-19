"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState, type FormEvent } from "react";
import { useMe } from "@/components/desk/AppShell";
import { btn, card, Empty, ghostBtn, input, Page } from "@/components/desk/ui";
import { api, ApiError } from "@/lib/desk/api";
import { PlatformTabs } from "./PlatformTabs";

const ROLES = ["owner", "admin", "support", "viewer"] as const;
type OpRole = (typeof ROLES)[number];
interface Operator { identityId: string; name: string; email: string; role: OpRole; source: "env" | "console"; mfa: boolean; since: string; self: boolean }

/** Operadores da plataforma e seus papéis. Só owner altera; quem vem da configuração do servidor fica travado. */
export function PlatformOperators() {
  const t = useTranslations("platform.operators");
  const tp = useTranslations("platform");
  const format = useFormatter();
  const me = useMe();
  const [rows, setRows] = useState<Operator[] | null>(null);
  const [form, setForm] = useState({ email: "", role: "support" as OpRole });
  const [msg, setMsg] = useState<{ ok?: string; err?: string } | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const isOwner = me.platformRole === "owner";

  useEffect(() => {
    let alive = true;
    api.get<Operator[]>("platform/operators").then((r) => alive && setRows(r), () => alive && setMsg({ err: tp("error") }));
    return () => { alive = false; };
  }, [tp]);

  if (!me.platformAdmin) return <Page title={tp("title")}><Empty>{tp("forbidden")}</Empty></Page>;
  const fail = (x: unknown) => {
    const code = x instanceof ApiError ? x.code : "";
    setMsg({ err: code === "account_not_found" ? t("noAccount") : code === "exists" ? t("exists") : code === "locked" ? t("locked") : tp("error") });
  };
  async function add(e: FormEvent) {
    e.preventDefault(); setMsg(null);
    try { setRows(await api.post<Operator[]>("platform/operators", { email: form.email.trim(), role: form.role })); setForm({ ...form, email: "" }); setMsg({ ok: t("added") }); }
    catch (x) { fail(x); }
  }
  async function setRole(o: Operator, role: OpRole) {
    setMsg(null);
    try { setRows(await api.patch<Operator[]>(`platform/operators/${o.identityId}`, { role })); setMsg({ ok: t("saved") }); } catch (x) { fail(x); }
  }
  async function remove(o: Operator) {
    if (confirm !== o.identityId) { setConfirm(o.identityId); return; }
    setConfirm(null); setMsg(null);
    try { await api.del(`platform/operators/${o.identityId}`); setRows((r) => r?.filter((x) => x.identityId !== o.identityId) ?? r); setMsg({ ok: t("removed") }); }
    catch (x) { fail(x); }
  }

  return (
    <Page title={tp("title")}>
      <PlatformTabs />
      <p className="mb-4 text-sm text-ax-muted">{t("lead")}</p>
      <ul className="mb-6 grid gap-2 text-sm md:grid-cols-4">
        {ROLES.map((r) => <li key={r} className={`${card} p-3`}><b>{t(`roles.${r}`)}</b><span className="mt-1 block text-xs text-ax-muted">{t(`rolesDesc.${r}`)}</span></li>)}
      </ul>
      {msg && <p role={msg.err ? "alert" : "status"} className={`mb-4 text-sm ${msg.err ? "text-ax-danger" : "text-ax-success"}`}>{msg.err ?? msg.ok}</p>}
      {isOwner && (
        <form onSubmit={add} className={`${card} mb-6 flex flex-wrap items-end gap-3 p-5`}>
          <label className="grid min-w-64 flex-1 gap-1 text-sm">{t("email")}<input className={input} type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
          <label className="grid gap-1 text-sm">{t("role")}
            <select className={input} value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as OpRole })}>
              {ROLES.map((r) => <option key={r} value={r}>{t(`roles.${r}`)}</option>)}
            </select>
          </label>
          <button className={btn} type="submit">{t("add")}</button>
          <p className="w-full text-xs text-ax-muted">{t("addHint")}</p>
        </form>
      )}
      {rows && (
        <div className={`${card} overflow-x-auto`}>
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-ax-muted"><tr>
              <th className="px-4 py-3 font-normal">{t("person")}</th><th className="px-2 py-3 font-normal">{t("role")}</th>
              <th className="px-2 py-3 font-normal">MFA</th><th className="px-2 py-3 font-normal">{t("origin")}</th><th />
            </tr></thead>
            <tbody>
              {rows.map((o) => {
                const locked = !isOwner || o.source === "env" || o.self;
                return (
                  <tr key={o.identityId} className="border-t border-ax-border">
                    <td className="px-4 py-2"><div className="font-medium">{o.name}{o.self ? ` (${t("you")})` : ""}</div><div className="text-xs text-ax-muted">{o.email}</div></td>
                    <td className="px-2 py-2">
                      {locked ? t(`roles.${o.role}`) : (
                        <select className={`${input} w-auto`} value={o.role} aria-label={t("role")} onChange={(e) => setRole(o, e.target.value as OpRole)}>
                          {ROLES.map((r) => <option key={r} value={r}>{t(`roles.${r}`)}</option>)}
                        </select>
                      )}
                    </td>
                    <td className="px-2 py-2">{o.mfa ? tp("mfaOn") : <span className="text-ax-warning">{tp("mfaOff")}</span>}</td>
                    <td className="px-2 py-2 text-xs text-ax-muted">{t(`source.${o.source}`)} · {format.dateTime(new Date(o.since), { dateStyle: "medium" })}</td>
                    <td className="px-4 py-2 text-right">
                      {!locked && (
                        <button type="button" className={`${ghostBtn} ${confirm === o.identityId ? "border-ax-danger text-ax-danger" : ""}`} onClick={() => remove(o)} onBlur={() => setConfirm(null)}>
                          {confirm === o.identityId ? tp("confirm") : t("remove")}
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
    </Page>
  );
}
