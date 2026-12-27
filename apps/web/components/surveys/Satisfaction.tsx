"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState, type FormEvent } from "react";
import { useMe } from "@/components/desk/AppShell";
import { btn, card, Empty, input, Page } from "@/components/desk/ui";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/desk/api";

export interface SurveyItem {
  id: string; kind: "csat" | "nps"; score: number | null; comment: string | null; createdAt: string; answeredAt: string | null;
  ticketId: string | null; ticketNumber: number | null; ticketSubject: string | null;
  clientName: string | null; contactName: string | null; technicianName: string | null;
}
interface Score {
  csat: { surveys: number; answered: number; responseRate: number | null; average: number | null; satisfied: number | null };
  nps: { surveys: number; answered: number; promoters: number; passives: number; detractors: number; score: number | null };
}
type Line = Score & { id: string; name: string | null };
interface Summary extends Score { byClient: Line[]; byTechnician: Line[] }

/** Registro das respostas de CSAT e NPS: números do período, por cliente, por técnico e uma a uma. */
export function Satisfaction() {
  const t = useTranslations("surveys.page");
  const format = useFormatter();
  const me = useMe();
  const canSend = me.role === "admin" || me.role === "manager";
  const [days, setDays] = useState(90);
  const [client, setClient] = useState("");
  const [tech, setTech] = useState("");
  const [data, setData] = useState<{ summary: Summary; all: Summary; items: SurveyItem[] } | "error" | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let alive = true;
    const from = new Date(Date.now() - days * 86_400_000).toISOString();
    const q = new URLSearchParams({ from, ...(client ? { clientOrgId: client } : {}), ...(tech ? { technicianId: tech } : {}) });
    Promise.all([api.get<Summary>(`surveys/summary?${q}`), api.get<Summary>(`surveys/summary?from=${from}`), api.get<{ items: SurveyItem[] }>(`surveys?${q}`)])
      .then(([summary, all, list]) => alive && setData({ summary, all, items: list.items }), () => alive && setData("error"));
    return () => { alive = false; };
  }, [days, client, tech, version]);

  const pct = (v: number | null) => (v === null ? "—" : `${format.number(v, { maximumFractionDigits: 1 })}%`);
  const num = (v: number | null) => (v === null ? "—" : format.number(v, { maximumFractionDigits: 2 }));

  async function sendNps(e: FormEvent) {
    e.preventDefault(); setSent(null);
    try {
      const r = await api.post<{ created: number }>("surveys/nps", { clientOrgId: client });
      setSent(t("npsSent", { n: r.created })); setVersion((v) => v + 1);
    } catch { setSent(t("error")); }
  }

  if (data === "error") return <Page title={t("title")}><Empty>{t("error")}</Empty></Page>;
  if (!data) return <Page title={t("title")}><Empty>{t("loading")}</Empty></Page>;
  const { summary, all, items } = data;
  const kpi = (label: string, value: string, sub: string) => (
    <div className={`${card} p-4`}><p className="text-xs text-ax-muted">{label}</p><p className="mt-1 text-3xl font-semibold tabular-nums">{value}</p><p className="mt-1 text-xs text-ax-muted">{sub}</p></div>
  );
  const table = (title: string, rows: Line[]) => (
    <section className={`${card} overflow-x-auto p-4`}>
      <h2 className="mb-2 text-sm font-semibold">{title}</h2>
      {!rows.length ? <p className="text-sm text-ax-muted">{t("empty")}</p> : (
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-ax-muted"><tr><th className="py-1 pr-3 font-medium">{t("name")}</th><th className="pr-3 font-medium">{t("answers")}</th><th className="pr-3 font-medium">CSAT</th><th className="font-medium">NPS</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id} className="border-t border-ax-border"><td className="py-1.5 pr-3">{r.name}</td><td className="pr-3 tabular-nums">{r.csat.answered + r.nps.answered}</td><td className="pr-3 tabular-nums">{pct(r.csat.satisfied)}</td><td className="tabular-nums">{r.nps.score ?? "—"}</td></tr>
          ))}</tbody>
        </table>
      )}
    </section>
  );
  const select = (label: string, value: string, set: (v: string) => void, rows: Line[]) => (
    <label className="grid gap-1 text-xs text-ax-muted">{label}
      <select className={input} value={value} onChange={(e) => { set(e.target.value); setSent(null); }}>
        <option value="">{t("all")}</option>
        {rows.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
      </select>
    </label>
  );

  return (
    <Page title={t("title")}>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-xs text-ax-muted">{t("period")}
          <select className={input} value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {[30, 90, 180, 365].map((d) => <option key={d} value={d}>{t("days", { n: d })}</option>)}
          </select>
        </label>
        {select(t("client"), client, setClient, all.byClient)}
        {me.role !== "technician" && select(t("technician"), tech, setTech, all.byTechnician)}
        {canSend && client && <form onSubmit={sendNps}><button type="submit" className={btn}>{t("sendNps")}</button></form>}
        {sent && <p role="status" className="text-sm text-ax-muted">{sent}</p>}
      </div>
      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {kpi(t("csatSatisfied"), pct(summary.csat.satisfied), t("csatSub", { avg: num(summary.csat.average), n: summary.csat.answered }))}
        {kpi(t("responseRate"), pct(summary.csat.responseRate), t("responseSub", { n: summary.csat.surveys }))}
        {kpi("NPS", summary.nps.score === null ? "—" : String(summary.nps.score), t("npsSub", { n: summary.nps.answered }))}
        {kpi(t("npsSplit"), `${summary.nps.promoters} / ${summary.nps.passives} / ${summary.nps.detractors}`, t("npsSplitSub"))}
      </div>
      <div className="mb-4 grid gap-3 lg:grid-cols-2">{table(t("byClient"), summary.byClient)}{table(t("byTechnician"), summary.byTechnician)}</div>
      <section className={`${card} p-4`}>
        <h2 className="mb-2 text-sm font-semibold">{t("responses")}</h2>
        {!items.length ? <p className="text-sm text-ax-muted">{t("empty")}</p> : (
          <ul className="divide-y divide-ax-border text-sm">
            {items.map((i) => (
              <li key={i.id} className="flex flex-wrap items-start gap-3 py-2">
                <span className="w-24 flex-none font-semibold tabular-nums">{i.kind.toUpperCase()} {i.score ?? "—"}</span>
                <span className="min-w-0 flex-1">
                  <span className="block">{[i.contactName, i.clientName].filter(Boolean).join(" · ")}</span>
                  {i.ticketId && <Link href={`/tickets/${i.ticketId}`} className="text-ax-muted hover:text-ax-text">#{i.ticketNumber} {i.ticketSubject}</Link>}
                  {i.comment && <span className="mt-1 block whitespace-pre-wrap">{i.comment}</span>}
                </span>
                <span className="text-right text-xs text-ax-muted">{i.technicianName}<br />{i.answeredAt ? format.dateTime(new Date(i.answeredAt), { dateStyle: "short" }) : t("waiting")}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </Page>
  );
}
