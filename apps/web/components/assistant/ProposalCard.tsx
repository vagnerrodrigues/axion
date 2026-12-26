"use client";

import { ArrowRight, Check, CircleCheck, MessageSquareReply, PencilLine, TicketPlus, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";
import { primaryBtn, secondaryBtn, Spinner } from "@/components/desk/ticket/parts";
import { Link } from "@/i18n/navigation";
import { DATA_CHANGED, ROUTES, type Audience, type Proposal } from "@/lib/assistant/api";
import { api, ApiError } from "@/lib/desk/api";

const KIND = { "assistant.create_ticket": "create", "portal.create_ticket": "create", "assistant.update_ticket": "update", "portal.reply": "reply", "portal.resolve": "resolve", "assistant.add_note": "note" } as const;
const DONE = { create: "created", update: "updated", reply: "replied", resolve: "resolved", note: "noted" } as const;
const ICON = { create: TicketPlus, update: PencilLine, reply: MessageSquareReply, resolve: CircleCheck, note: PencilLine };

/** Ação proposta pela IA. Mostra os dados gravados no servidor (não o texto do modelo); só vale depois de confirmar. */
export function ProposalCard({ proposal: p, audience, onDecided, onNew, simulated }: { proposal: Proposal; audience: Audience; onDecided?: (p: Proposal) => void; onNew?: () => void; simulated?: boolean }) {
  const t = useTranslations("assistant.proposal");
  const tp = useTranslations("desk.priority");
  const ts = useTranslations("desk.status");
  const ty = useTranslations("desk.ticket.types");
  const { proposals, base } = ROUTES[audience];
  const kind = KIND[p.action];
  const [busy, setBusy] = useState<false | "approve" | "reject">(false);
  const [error, setError] = useState<string | null>(null);

  async function decide(action: "approve" | "reject") {
    setBusy(action); setError(null);
    try {
      const r = await api.post<{ approval: Pick<Proposal, "status" | "result"> }>(`${proposals}/${p.id}/${action}`, {});
      onDecided?.({ ...p, status: r.approval.status, result: r.approval.result });
      if (action === "approve") dispatchEvent(new Event(DATA_CHANGED));
    } catch (e) {
      setError(t(e instanceof ApiError && e.code === "proposal_stale" ? "stale" : e instanceof ApiError && e.code === "approval_pending" ? "approvalPending" : e instanceof ApiError && e.code === "ticket_closed" ? "ticketClosed" : e instanceof ApiError && e.code === "already_resolved" ? "alreadyResolved" : e instanceof ApiError && e.code === "assignee_required" ? "assigneeRequired" : "error"));
    }
    setBusy(false);
  }

  const rows: [string, ReactNode][] = [];
  const add = (label: string, value: ReactNode) => { if (value) rows.push([label, value]); };
  const diff = (from: string, to: string) => (
    <span className="inline-flex flex-wrap items-center gap-1.5"><span className="text-ax-muted">{from}</span><ArrowRight aria-label={t("to")} className="size-3 text-ax-subtle" /><b className="font-medium">{to}</b></span>
  );
  if (p.action === "assistant.create_ticket") {
    const { ticket, names } = p.payload;
    add(t("subject"), ticket.subject);
    add(t("description"), ticket.description && <span className="line-clamp-6 whitespace-pre-wrap">{ticket.description}</span>);
    add(t("client"), names.client);
    add(t("contact"), names.contact);
    add(t("type"), ty(ticket.type as "incident"));
    add(t("priority"), tp(ticket.priority));
    add(t("assignee"), names.assignee);
  } else if (p.action === "portal.create_ticket") {
    const { ticket } = p.payload;
    add(t("subject"), ticket.subject);
    add(t("description"), ticket.description && <span className="whitespace-pre-wrap">{ticket.description}</span>);
    add(t("type"), ticket.type && t(`portalType.${ticket.type}`));
    add(t("urgency"), tp(ticket.priority));
  } else if (p.action === "portal.reply") {
    add(t("ticket"), <Link className="hover:underline" href={`${base}/tickets/${p.payload.ticketId}`}>#{p.payload.number} {p.payload.subject}</Link>);
    add(t("message"), <span className="whitespace-pre-wrap">{p.payload.message.body}</span>);
  } else if (p.action === "portal.resolve" || p.action === "assistant.add_note") {
    add(t("ticket"), <Link className="hover:underline" href={`${base}/tickets/${p.payload.ticketId}`}>#{p.payload.number} {p.payload.subject}</Link>);
    add(t("noteLabel"), <span className="whitespace-pre-wrap">{p.payload.note}</span>);
  } else {
    const { changes: c, names } = p.payload;
    add(t("ticket"), <Link className="hover:underline" href={`/tickets/${p.payload.ticketId}`}>#{p.payload.number} {p.payload.subject}</Link>);
    add(t("status"), c.status && diff(ts(c.status.from), ts(c.status.to)));
    add(t("priority"), c.priority && diff(tp(c.priority.from), tp(c.priority.to)));
    add(t("type"), c.type && diff(ty(c.type.from as "incident"), ty(c.type.to as "incident")));
    add(t("assignee"), c.assigneeId && diff(names.assigneeFrom ?? t("nobody"), names.assigneeTo ?? t("nobody")));
  }
  const Icon = ICON[kind];

  return (
    <section aria-label={t("title")} className="mt-3 rounded-ax-lg border border-dashed border-ax-accent/45 bg-ax-accent/[0.06] p-3.5 text-sm">
      <p className="mb-2.5 flex items-center gap-2 font-semibold"><Icon aria-hidden className="size-4 text-ax-accent" />{t(kind)}</p>
      <dl className="space-y-1.5">
        {rows.map(([label, value]) => (
          <div key={label} className="grid grid-cols-[88px_minmax(0,1fr)] gap-2"><dt className="text-ax-muted">{label}</dt><dd className="break-words">{value}</dd></div>
        ))}
      </dl>
      {p.action === "portal.create_ticket" && p.status === "pending" && <p className="mt-3 text-xs text-ax-muted">{t("attached")}</p>}
      {error && <p role="alert" className="mt-3 text-xs text-ax-danger">{error}</p>}
      {simulated ? <p role="status" className="mt-3 text-xs font-medium text-ax-warning">{t("simulated")}</p> : p.status === "pending" ? (
        <div className="mt-3.5 grid grid-cols-2 gap-2">
          <button type="button" className={primaryBtn} disabled={!!busy} onClick={() => decide("approve")}>{busy === "approve" ? <Spinner /> : <Check aria-hidden className="size-4" />}{t("confirm")}</button>
          <button type="button" className={secondaryBtn} disabled={!!busy} onClick={() => decide("reject")}>{busy === "reject" ? <Spinner /> : <X aria-hidden className="size-4" />}{t("discard")}</button>
        </div>
      ) : p.status === "approved" ? (
        <>
          <p role="status" className="mt-3 flex items-center gap-1.5 text-ax-success">
            <CircleCheck aria-hidden className="size-4" />{t(DONE[kind])}
            {p.result && <Link className="font-semibold underline-offset-2 hover:underline" href={`${base}/tickets/${p.result.ticketId}`}>#{p.result.number}</Link>}
          </p>
          {p.action === "portal.create_ticket" && p.result && (
            <>
              <p className="mt-2 text-ax-muted">{t("openedThanks")}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Link className={primaryBtn} href={`${base}/tickets/${p.result.ticketId}`}>{t("follow")}</Link>
                {onNew && <button type="button" className={secondaryBtn} onClick={onNew}>{t("another")}</button>}
              </div>
            </>
          )}
        </>
      ) : <p role="status" className="mt-3 text-xs text-ax-muted">{t("discarded")}</p>}
    </section>
  );
}
