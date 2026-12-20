"use client";

import { ClipboardList, Puzzle, ShieldCheck } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Card, PanelHeader } from "@/components/ui/primitives";
import { ApprovalList, DecisionForm, ProblemStatusPill, useItsmError } from "@/components/itsm/common";
import { Link } from "@/i18n/navigation";
import { api, type TicketDetail } from "@/lib/desk/api";
import { code, type ProblemStatus } from "@/lib/itsm";
import { useMe } from "../AppShell";

/** Requisição do catálogo: respostas do formulário, aprovação e problemas ligados (ITSM). */
export function ItsmPanels({ ticket, onDone }: { ticket: TicketDetail; onDone: () => Promise<void> }) {
  const t = useTranslations("itsm.ticket");
  const me = useMe();
  const errorText = useItsmError();
  const [err, setErr] = useState<string | null>(null);
  const answers = ticket.customFields?.answers ?? {};
  const mine = ticket.approvals.find((a) => a.approverId === me.identity.id && a.status === "pending");
  const show = (v: unknown) => (typeof v === "boolean" ? (v ? t("yes") : t("no")) : String(v ?? "—"));
  if (!ticket.catalogItem && ticket.approvals.length === 0 && ticket.problems.length === 0) return null;
  return (
    <>
      {ticket.catalogItem && (
        <Card className="p-5 text-sm">
          <PanelHeader icon={ClipboardList} title={t("request", { name: ticket.catalogItem.name })} />
          {ticket.catalogItem.fields.length === 0 ? <p className="mt-3 text-ax-muted">{t("noAnswers")}</p> : (
            <dl className="mt-3 space-y-2">
              {ticket.catalogItem.fields.map((f) => (
                <div key={f.key}><dt className="text-xs text-ax-muted">{f.label}</dt><dd className="whitespace-pre-wrap">{show(answers[f.key])}</dd></div>
              ))}
            </dl>
          )}
        </Card>
      )}
      {ticket.approvals.length > 0 && (
        <Card className="space-y-3 p-5 text-sm">
          <PanelHeader icon={ShieldCheck} title={t("approval")} />
          {ticket.approvalStatus === "pending" && <p className="text-xs text-ax-warning">{t("pendingHint")}</p>}
          <ApprovalList items={ticket.approvals} />
          {mine && !me.support && (
            <DecisionForm onDecide={async (decision, comment) => {
              try { await api.post(`approvals/tickets/${ticket.id}`, { decision, comment }); setErr(null); } catch (e) { setErr(errorText(e)); }
              await onDone();
            }} />
          )}
          {err && <p role="alert" className="text-xs text-ax-danger">{err}</p>}
        </Card>
      )}
      {ticket.problems.length > 0 && (
        <Card className="p-5 text-sm">
          <PanelHeader icon={Puzzle} title={t("problems")} />
          <ul className="mt-3 space-y-1.5">
            {ticket.problems.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-2">
                <Link href={`/problems/${p.id}`} className="truncate hover:text-ax-accent"><span className="text-ax-muted">{code("PRB", p.number)}</span> {p.title}</Link>
                <ProblemStatusPill s={p.status as ProblemStatus} />
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
