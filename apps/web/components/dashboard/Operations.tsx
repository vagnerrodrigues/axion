"use client";

import { ArrowRight, Building2, ChevronRight, CircleCheck, Clock, Flame, Hourglass, TriangleAlert, UserX, Users, Zap } from "lucide-react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { Sparkline } from "@/components/charts/Sparkline";
import { Avatar, Card, EmptyState, PanelHeader, Tooltip } from "@/components/ui/primitives";
import { Link } from "@/i18n/navigation";
import type { AttentionReason, Cockpit, Priority } from "@/lib/desk/api";

const PRIORITY_PILL: Record<Priority, string> = {
  critical: "bg-ax-danger/12 text-ax-danger ring-ax-danger/25",
  high: "bg-ax-accent/12 text-ax-accent ring-ax-accent/25",
  medium: "bg-ax-warning/10 text-ax-warning ring-ax-warning/20",
  low: "bg-ax-surface-3 text-ax-muted ring-ax-border-strong",
};

const REASON = {
  breached: { icon: Flame, tone: "text-ax-danger" },
  due_soon: { icon: Hourglass, tone: "text-ax-warning" },
  critical: { icon: TriangleAlert, tone: "text-ax-danger" },
  unassigned: { icon: UserX, tone: "text-ax-muted" },
  waiting: { icon: Clock, tone: "text-ax-muted" },
} satisfies Record<AttentionReason, unknown>;

export function ViewAll({ href, label }: { href: string; label: string }) {
  return (
    <Link href={href} className="group inline-flex items-center gap-1 rounded-ax-sm text-xs font-medium text-ax-muted transition-colors hover:text-ax-text">
      {label}<ArrowRight aria-hidden className="size-3.5 transition-transform duration-200 ease-ax group-hover:translate-x-0.5" />
    </Link>
  );
}

/**
 * Atenção agora: chamados que pedem ação, do maior risco para o menor
 * (a ordem vem da API: SLA estourado, SLA vencendo, crítico, sem responsável, aguardando cliente).
 */
export function AttentionPanel({ items }: { items: Cockpit["attention"] }) {
  const t = useTranslations("desk.cockpit");
  const tp = useTranslations("desk.priority");
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });

  const when = (i: Cockpit["attention"][number]) => {
    if ((i.reason === "breached" || i.reason === "due_soon") && i.resolutionDueAt) {
      const due = new Date(i.resolutionDueAt);
      return { text: format.relativeTime(due, now), title: t("dueAt", { at: format.dateTime(due, { dateStyle: "short", timeStyle: "short" }) }), tone: REASON[i.reason].tone };
    }
    const c = new Date(i.createdAt);
    return { text: format.relativeTime(c, now), title: t("openedAt", { at: format.dateTime(c, { dateStyle: "short", timeStyle: "short" }) }), tone: "text-ax-muted" };
  };

  return (
    <Card className="relative flex flex-col overflow-hidden p-5">
      <span aria-hidden className="pointer-events-none absolute -left-24 -top-24 size-64 rounded-full bg-ax-accent/10 blur-3xl" />
      <PanelHeader icon={Zap} accent title={<span className="uppercase tracking-[0.06em]">{t("attention")}</span>}
        action={<ViewAll href="/tickets" label={t("viewAll")} />} />
      {items.length === 0 ? (
        <EmptyState icon={CircleCheck} title={t("attentionEmpty")} body={t("attentionEmptyBody")} />
      ) : (
        <ul className="relative mt-3 divide-y divide-ax-border/70">
          {items.map((i) => {
            const R = REASON[i.reason];
            const w = when(i);
            return (
              <li key={i.id}>
                <Link href={`/tickets/${i.id}`}
                  className="group -mx-2 grid grid-cols-[72px_1fr_auto] items-center gap-3 rounded-ax-sm px-2 py-2.5 transition-colors duration-150 ease-ax hover:bg-ax-surface-2 sm:grid-cols-[76px_52px_1fr_auto_16px]">
                  <span className={`inline-flex h-6 items-center justify-center rounded-md text-[11px] font-semibold ring-1 ring-inset ${PRIORITY_PILL[i.priority]}`}>{tp(i.priority)}</span>
                  <span className="hidden text-xs tabular-nums text-ax-subtle sm:block">#{i.number}</span>
                  <span className="min-w-0">
                    <span className="block truncate text-sm text-ax-text group-hover:text-white">{i.subject}</span>
                    <span className="mt-0.5 flex items-center gap-1.5 text-xs text-ax-muted">
                      <R.icon aria-hidden className={`size-3.5 flex-none ${R.tone}`} />
                      <span className="truncate">{t(`reason.${i.reason}`)}{i.clientName ? ` · ${i.clientName}` : ""}</span>
                    </span>
                  </span>
                  <time dateTime={i.reason === "breached" || i.reason === "due_soon" ? i.resolutionDueAt ?? i.createdAt : i.createdAt}
                    title={w.title} className={`text-right text-xs tabular-nums ${w.tone}`}>{w.text}</time>
                  <ChevronRight aria-hidden className="hidden size-4 text-ax-subtle transition-transform duration-200 ease-ax group-hover:translate-x-0.5 group-hover:text-ax-text sm:block" />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

/** Clientes com mais chamados ativos, com novos chamados por dia (14 dias) como tendência. */
export function TopClientsPanel({ clients }: { clients: Cockpit["topClients"] }) {
  const t = useTranslations("desk.cockpit");
  return (
    <Card className="flex flex-col p-5">
      <PanelHeader icon={Users} title={<span className="uppercase tracking-[0.06em]">{t("topClients")}</span>}
        action={<ViewAll href="/clients" label={t("viewAll")} />} />
      {clients.length === 0 ? (
        <EmptyState icon={Building2} title={t("topClientsEmpty")} body={t("topClientsEmptyBody")} />
      ) : (
        <ul className="mt-3 divide-y divide-ax-border/70">
          {clients.map((c) => (
            <li key={c.id}>
              <Link href={`/clients/${c.id}`}
                className="group -mx-2 grid grid-cols-[36px_1fr_auto] items-center gap-3 rounded-ax-sm px-2 py-2.5 transition-colors duration-150 ease-ax hover:bg-ax-surface-2 sm:grid-cols-[36px_1fr_auto_96px]">
                <Avatar name={c.name} size={34} />
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{c.name}</span>
                  {c.breached > 0 && <span className="mt-0.5 block text-xs text-ax-danger">{t("clientBreached", { n: c.breached })}</span>}
                </span>
                <span className="text-right text-xs tabular-nums text-ax-muted">{t("openN", { n: c.open })}</span>
                <span className="hidden justify-end sm:flex">
                  <Tooltip content={t("clientTrend")}>
                    <Sparkline values={c.trend} width={88} height={28} label={t("clientTrendAria", { name: c.name, n: c.trend.reduce((s, x) => s + x, 0) })} />
                  </Tooltip>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
