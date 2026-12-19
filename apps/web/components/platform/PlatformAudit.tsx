"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { useMe } from "@/components/desk/AppShell";
import { card, Empty, input, Page } from "@/components/desk/ui";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/desk/api";
import { PlatformTabs } from "./PlatformTabs";

interface Row {
  scope: "tenant" | "platform"; tenant: { id: string; name: string } | null; actorType: string; actorName: string | null;
  action: string; targetType: string | null; targetId: string | null; ip: string | null; at: string;
}

/** Auditoria global: ações do operador em todas as organizações e na plataforma (ou tudo, com o filtro). */
export function PlatformAudit() {
  const t = useTranslations("platform.audit");
  const tp = useTranslations("platform");
  const format = useFormatter();
  const me = useMe();
  const [all, setAll] = useState(false);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [q, setQ] = useState("");
  const [err, setErr] = useState(false);

  useEffect(() => {
    let alive = true;
    api.get<Row[]>(`platform/audit?limit=300${all ? "&all=1" : ""}`).then((r) => { if (alive) { setRows(r); setErr(false); } }, () => alive && setErr(true));
    return () => { alive = false; };
  }, [all]);

  if (!me.platformAdmin) return <Page title={tp("title")}><Empty>{tp("forbidden")}</Empty></Page>;
  const needle = q.trim().toLowerCase();
  const list = (rows ?? []).filter((r) => !needle || `${r.action} ${r.tenant?.name ?? ""} ${r.actorName ?? ""} ${r.targetId ?? ""}`.toLowerCase().includes(needle));

  return (
    <Page title={tp("title")}>
      <PlatformTabs />
      <p className="mb-4 text-sm text-ax-muted">{t("lead")}</p>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-[var(--ax-accent)]" checked={all} onChange={(e) => setAll(e.target.checked)} />{t("all")}</label>
        <input className={`${input} max-w-xs`} type="search" placeholder={t("search")} aria-label={t("search")} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {err && <p role="alert" className="mb-4 text-sm text-ax-danger">{tp("error")}</p>}
      {rows === null ? null : list.length === 0 ? <Empty>{t("empty")}</Empty> : (
        <div className={`${card} overflow-x-auto`}>
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-ax-muted"><tr>
              <th className="px-4 py-3 font-normal">{t("cols.when")}</th><th className="px-2 py-3 font-normal">{t("cols.where")}</th>
              <th className="px-2 py-3 font-normal">{t("cols.who")}</th><th className="px-2 py-3 font-normal">{t("cols.action")}</th>
              <th className="px-4 py-3 font-normal">{t("cols.ip")}</th>
            </tr></thead>
            <tbody>
              {list.map((r, i) => (
                <tr key={`${r.at}-${i}`} className="border-t border-ax-border">
                  <td className="px-4 py-2 text-xs whitespace-nowrap text-ax-muted">{format.dateTime(new Date(r.at), { dateStyle: "short", timeStyle: "medium" })}</td>
                  <td className="px-2 py-2">
                    {r.tenant ? <Link className="hover:text-ax-accent hover:underline" href={`/platform/tenants/${r.tenant.id}`}>{r.tenant.name}</Link>
                      : <span className="rounded bg-ax-accent/15 px-1.5 py-0.5 text-xs text-ax-accent">{t("platformScope")}</span>}
                  </td>
                  <td className="px-2 py-2">{r.actorName ?? t(`actor.${r.actorType === "agent" ? "agent" : "system"}`)}</td>
                  <td className="px-2 py-2"><code className="text-xs">{r.action}</code>{r.targetType && <span className="ml-2 text-xs text-ax-muted">{r.targetType}</span>}</td>
                  <td className="px-4 py-2 font-mono text-xs text-ax-muted">{r.ip ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Page>
  );
}
