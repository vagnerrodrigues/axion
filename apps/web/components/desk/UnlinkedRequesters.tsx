"use client";

import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { api, ApiError, type Client, type Invitation, type UnlinkedRequester } from "@/lib/desk/api";
import { useMe } from "./AppShell";
import { btn, card, ghostBtn, input } from "./ui";

/** Quem é solicitante mas não está em nenhuma empresa: contas sem vínculo e convites antigos sem cadastro. */
export function UnlinkedRequesters({ companies, onLinked }: { companies: Client[]; onLinked: () => void }) {
  const t = useTranslations("desk.people.unlinked");
  const me = useMe();
  const canManage = ["admin", "manager", "coordinator"].includes(me.role ?? "") && !me.support;
  const canRevoke = ["admin", "manager"].includes(me.role ?? "") && !me.support;
  const [rows, setRows] = useState<UnlinkedRequester[]>([]);
  const [invites, setInvites] = useState<Invitation[]>([]);
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!canManage) return;
    const [r, i] = await Promise.all([
      api.get<UnlinkedRequester[]>("contacts/unlinked"),
      canRevoke ? api.get<Invitation[]>("team/invitations") : Promise.resolve([]),
    ]);
    setRows(r); setInvites(i.filter((x) => x.role === "requester" && !x.contactId));
  }, [canManage, canRevoke]);
  useEffect(() => { const id = setTimeout(() => void load().catch(() => setError(t("error"))), 0); return () => clearTimeout(id); }, [load, t]);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true); setError(null);
    try { await fn(); await load(); onLinked(); }
    catch (e) { setError(e instanceof ApiError && e.code === "duplicate" ? t("duplicate") : t("error")); }
    finally { setBusy(false); }
  }

  if (rows.length === 0 && invites.length === 0) return error ? <p role="alert" className="mb-4 text-sm text-ax-danger">{error}</p> : null;

  return (
    <section className={`${card} mb-5 p-4 text-sm`} aria-labelledby="unlinked-title">
      <h2 id="unlinked-title" className="font-semibold text-ax-warning">{t("title")}</h2>
      <p className="mt-1 text-xs text-ax-muted">{t("lead")}</p>
      {error && <p role="alert" className="mt-2 text-xs text-ax-danger">{error}</p>}
      <ul className="mt-3 divide-y divide-ax-border">
        {rows.map((r) => (
          <li key={r.identityId} className="flex flex-wrap items-center gap-2 py-2">
            <div className="min-w-48 flex-1">
              <div className="font-medium">{r.name}{r.deactivatedAt && <span className="ml-2 text-xs text-ax-muted">{t("noAccess")}</span>}</div>
              <div className="text-xs text-ax-muted">{r.email}</div>
            </div>
            <select className={input.replace("w-full", "w-auto")} value={choice[r.identityId] ?? ""} aria-label={t("companyOf", { name: r.name })}
              onChange={(e) => setChoice({ ...choice, [r.identityId]: e.target.value })}>
              <option value="">{t("chooseCompany")}</option>
              {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <button className={btn} type="button" disabled={busy || !choice[r.identityId]}
              onClick={() => run(() => api.post("contacts/link", { identityId: r.identityId, clientOrgId: choice[r.identityId] }))}>{t("link")}</button>
          </li>
        ))}
        {invites.map((i) => (
          <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span>{i.email} · <span className="text-ax-muted">{t("pendingInvite")}</span></span>
            <button className={ghostBtn} type="button" disabled={busy} onClick={() => run(() => api.del(`team/invitations/${i.id}`))}>{t("revoke")}</button>
          </li>
        ))}
      </ul>
    </section>
  );
}
