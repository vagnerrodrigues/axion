"use client";

import { useTranslations } from "next-intl";
import { useState, type FormEvent } from "react";
import { ApiError } from "@/lib/desk/api";
import type { Approval, ChangeStatus, ProblemStatus, ReleaseStatus, Risk } from "@/lib/itsm";
import { btn, ghostBtn, input } from "@/components/desk/ui";

const KNOWN = [
  "approval_pending", "not_approver", "already_decided", "workaround_required", "root_cause_required", "plans_required", "approvers_required",
  "window_required", "closure_notes_required", "invalid_transition", "change_locked", "changes_pending", "invalid_window", "not_pending",
  "invalid_answers", "approver_required", "duplicate", "not_found", "validation_failed",
] as const;

/** Mensagem traduzida para o código de erro da API. */
export function useItsmError() {
  const t = useTranslations("itsm.errors");
  return (e: unknown) => {
    const c = e instanceof ApiError ? e.code : "";
    return (KNOWN as readonly string[]).includes(c) ? t(c as (typeof KNOWN)[number]) : t("generic");
  };
}

const tone = {
  neutral: "bg-ax-surface-2 text-ax-muted",
  info: "bg-ax-info/15 text-ax-info",
  accent: "bg-ax-accent/15 text-ax-accent",
  warn: "bg-ax-warning/15 text-ax-warning",
  ok: "bg-ax-success/15 text-ax-success",
  bad: "bg-ax-danger/15 text-ax-danger",
} as const;
export const Pill = ({ k, children }: { k: keyof typeof tone; children: React.ReactNode }) =>
  <span className={`inline-flex whitespace-nowrap rounded px-2 py-0.5 text-xs font-medium ${tone[k]}`}>{children}</span>;

const CHANGE_TONE: Record<ChangeStatus, keyof typeof tone> = {
  draft: "neutral", pending_approval: "warn", approved: "info", rejected: "bad", scheduled: "accent", in_progress: "accent",
  completed: "ok", failed: "bad", cancelled: "neutral",
};
export function ChangeStatusPill({ s }: { s: ChangeStatus }) {
  const t = useTranslations("itsm.changes.status");
  return <Pill k={CHANGE_TONE[s]}>{t(s)}</Pill>;
}
const PROBLEM_TONE: Record<ProblemStatus, keyof typeof tone> = { open: "warn", investigating: "accent", known_error: "info", resolved: "ok", closed: "neutral" };
export function ProblemStatusPill({ s }: { s: ProblemStatus }) {
  const t = useTranslations("itsm.problems.status");
  return <Pill k={PROBLEM_TONE[s]}>{t(s)}</Pill>;
}
const RELEASE_TONE: Record<ReleaseStatus, keyof typeof tone> = { planned: "neutral", in_progress: "accent", released: "ok", cancelled: "neutral" };
export function ReleaseStatusPill({ s }: { s: ReleaseStatus }) {
  const t = useTranslations("itsm.releases.status");
  return <Pill k={RELEASE_TONE[s]}>{t(s)}</Pill>;
}
export function RiskPill({ r }: { r: Risk }) {
  const t = useTranslations("itsm.changes.risk");
  return <Pill k={r === "high" ? "bad" : r === "medium" ? "warn" : "ok"}>{t(r)}</Pill>;
}

/** Lista de aprovações com quem decidiu, quando e o comentário. */
export function ApprovalList({ items }: { items: Approval[] }) {
  const t = useTranslations("itsm.approvals");
  return (
    <ul className="space-y-2 text-sm">
      {items.map((a) => (
        <li key={a.id} className="flex flex-wrap items-center justify-between gap-2">
          <span>{a.approverName}</span>
          <Pill k={a.status === "approved" ? "ok" : a.status === "rejected" ? "bad" : "warn"}>{t(`state.${a.status}`)}</Pill>
          {a.comment && <p className="w-full text-xs text-ax-muted">“{a.comment}”</p>}
        </li>
      ))}
    </ul>
  );
}

/** Aprovar ou rejeitar (rejeição pede motivo). */
export function DecisionForm({ onDecide }: { onDecide: (decision: "approved" | "rejected", comment?: string) => Promise<void> }) {
  const t = useTranslations("itsm.approvals");
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  async function go(decision: "approved" | "rejected", e?: FormEvent) {
    e?.preventDefault();
    setBusy(true);
    try { await onDecide(decision, comment.trim() || undefined); setComment(""); } finally { setBusy(false); }
  }
  return (
    <form onSubmit={(e) => go("approved", e)} className="grid gap-2">
      <textarea className={`${input} min-h-16`} value={comment} onChange={(e) => setComment(e.target.value)} placeholder={t("comment")} aria-label={t("comment")} maxLength={2000} />
      <div className="flex gap-2">
        <button className={btn} type="submit" disabled={busy}>{t("approve")}</button>
        <button className={ghostBtn} type="button" disabled={busy || comment.trim().length < 3} title={t("rejectHint")} onClick={() => go("rejected")}>{t("reject")}</button>
      </div>
    </form>
  );
}
