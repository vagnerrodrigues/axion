"use client";

import { CheckCheck } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { card, Empty, Page, PriorityBadge } from "@/components/desk/ui";
import { EmptyState } from "@/components/ui/primitives";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/desk/api";
import { code, type MyApprovals } from "@/lib/itsm";
import { DecisionForm, RiskPill, useItsmError } from "./common";

/** O que espera a minha decisão: requisições do catálogo e mudanças. */
export function ApprovalsPage() {
  const t = useTranslations("itsm.approvals");
  const format = useFormatter();
  const errorText = useItsmError();
  const [data, setData] = useState<MyApprovals | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => api.get<MyApprovals>("approvals/mine").then(setData, () => setData({ tickets: [], changes: [] })), []);
  useEffect(() => {
    let a = true;
    api.get<MyApprovals>("approvals/mine").then((r) => a && setData(r), () => a && setData({ tickets: [], changes: [] }));
    return () => { a = false; };
  }, []);

  async function decide(path: string, decision: "approved" | "rejected", comment?: string) {
    setError(null);
    try { await api.post(path, { decision, comment }); await load(); } catch (e) { setError(errorText(e)); }
  }
  const when = (iso: string | null) => (iso ? format.dateTime(new Date(iso), { dateStyle: "short", timeStyle: "short" }) : "—");

  if (!data) return <Page title={t("title")}><Empty>{t("loading")}</Empty></Page>;
  const total = data.tickets.length + data.changes.length;
  return (
    <Page title={t("title")}>
      <p className="-mt-3 mb-6 text-sm text-ax-muted">{t("lead")}</p>
      {error && <p role="alert" className="mb-4 text-sm text-ax-danger">{error}</p>}
      {total === 0 ? <div className={card}><EmptyState icon={CheckCheck} title={t("none")} body={t("noneBody")} /></div> : (
        <div className="grid gap-4 lg:grid-cols-2">
          {data.tickets.map((x) => (
            <article key={x.id} className={`${card} space-y-3 p-5`}>
              <header className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-xs text-ax-muted">{t("request")} · #{x.number} · {when(x.requestedAt)}</p>
                  <Link href={`/tickets/${x.id}`} className="font-semibold hover:text-ax-accent">{x.subject}</Link>
                </div>
                <PriorityBadge p={x.priority} />
              </header>
              <DecisionForm onDecide={(d, c) => decide(`approvals/tickets/${x.id}`, d, c)} />
            </article>
          ))}
          {data.changes.map((x) => (
            <article key={x.id} className={`${card} space-y-3 p-5`}>
              <header className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-xs text-ax-muted">{t("change")} · {code("CHG", x.number)} · {t("window")}: {when(x.plannedStart)}</p>
                  <Link href={`/changes/${x.id}`} className="font-semibold hover:text-ax-accent">{x.title}</Link>
                </div>
                <RiskPill r={x.risk} />
              </header>
              <DecisionForm onDecide={(d, c) => decide(`changes/${x.id}/decision`, d, c)} />
            </article>
          ))}
        </div>
      )}
    </Page>
  );
}
