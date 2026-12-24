"use client";

import { useFormatter, useNow, useTranslations } from "next-intl";
import type { ReactNode } from "react";
import type { Priority, Status, TicketRow } from "@/lib/desk/api";

export const Page = ({ title, actions, children }: { title: ReactNode; actions?: ReactNode; children: ReactNode }) => (
  <main className="mx-auto max-w-6xl px-4 py-6 md:px-8 lg:py-8">
    <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      <div className="flex flex-wrap gap-2">{actions}</div>
    </div>
    {children}
  </main>
);

export const btn = "rounded-ax bg-ax-accent px-3 py-2 text-sm font-medium text-ax-accent-contrast disabled:opacity-50";
export const ghostBtn = "rounded-ax border border-ax-border px-3 py-2 text-sm hover:bg-ax-surface-2 disabled:opacity-50";
export const input = "w-full rounded-ax-sm border border-ax-border bg-ax-bg px-3 py-2 text-sm placeholder:text-ax-muted";
export const card = "rounded-ax-xl border border-ax-border bg-ax-surface shadow-ax-card";

const PRIORITY_STYLE: Record<Priority, string> = {
  critical: "bg-ax-danger/15 text-ax-danger",
  high: "bg-ax-accent/15 text-ax-accent",
  medium: "bg-ax-warning/15 text-ax-warning",
  low: "bg-ax-surface-2 text-ax-muted",
};

export function PriorityBadge({ p }: { p: Priority }) {
  const t = useTranslations("desk.priority");
  return <span className={`rounded px-2 py-0.5 text-xs font-medium ${PRIORITY_STYLE[p]}`}>{t(p)}</span>;
}

export function StatusBadge({ s }: { s: Status }) {
  const t = useTranslations("desk.status");
  const tone = s === "resolved" || s === "closed" ? "text-ax-success" : s.startsWith("pending") || s === "on_hold" ? "text-ax-muted" : "text-ax-text";
  return <span className={`text-xs font-medium ${tone}`}>{t(s)}</span>;
}

/** Prazo de SLA com tempo restante relativo e cor por urgência. */
export function SlaDue({ t: ticket }: { t: Pick<TicketRow, "resolutionDueAt" | "resolutionBreached" | "status"> }) {
  const tr = useTranslations("desk.sla");
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  if (!ticket.resolutionDueAt) return <span className="text-xs text-ax-muted">{tr("none")}</span>;
  if (["resolved", "closed", "cancelled"].includes(ticket.status)) return <span className="text-xs text-ax-muted">—</span>;
  const due = new Date(ticket.resolutionDueAt);
  const left = due.getTime() - now.getTime();
  const tone = ticket.resolutionBreached || left < 0 ? "text-ax-danger" : left < 60 * 60_000 ? "text-ax-warning" : "text-ax-muted";
  return (
    <time dateTime={ticket.resolutionDueAt} title={format.dateTime(due, { dateStyle: "short", timeStyle: "short" })} className={`text-xs ${tone}`}>
      {left < 0 ? tr("breached", { ago: format.relativeTime(due, now) }) : format.relativeTime(due, now)}
    </time>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="rounded-ax-lg border border-dashed border-ax-border p-10 text-center text-sm text-ax-muted">{children}</div>;
}
