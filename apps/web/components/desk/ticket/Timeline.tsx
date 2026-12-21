"use client";

import { ChevronUp, Download, Globe, Lock, MessagesSquare, Paperclip, Timer } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { Avatar, Card, EmptyState, PanelHeader } from "@/components/ui/primitives";
import { api, type Message, type TicketDetail, type TimeEntry } from "@/lib/desk/api";
import { formatDuration } from "@/lib/desk/duration";
import { formatBytes, RichText, Segmented, useWhen } from "./parts";

type Filter = "all" | "client" | "internal" | "activity";
type Item =
  | { kind: "opening"; at: string; name: string }
  | { kind: "message"; at: string; m: Message; entry?: TimeEntry }
  | { kind: "activity"; at: string; e: TimeEntry };

const COLLAPSE_AFTER = 8;

/**
 * Histórico do chamado em ordem cronológica: abertura, conversa com o cliente, notas internas
 * e atividades registradas (apontamentos). Filtros por tipo; histórico longo começa recolhido.
 */
export function Timeline({ ticket, meId }: { ticket: TicketDetail; meId: string }) {
  const t = useTranslations("desk.workspace.history");
  const when = useWhen();
  const [filter, setFilter] = useState<Filter>("all");
  const [expanded, setExpanded] = useState(false);

  const items = useMemo<Item[]>(() => {
    const out: Item[] = [];
    if (ticket.description) out.push({ kind: "opening", at: ticket.createdAt, name: ticket.contact?.name ?? t("requester") });
    // Apontamento gravado junto com a mensagem (mesmo envio): vira etiqueta da mensagem, sem repetir o texto.
    const used = new Set<string>();
    for (const m of ticket.messages) {
      const entry = ticket.timeEntries.find((e) => !used.has(e.id) && e.identityId === m.authorId && e.description === m.body.slice(0, 2000)
        && e.createdAt && Math.abs(Date.parse(e.createdAt) - Date.parse(m.createdAt)) < 5_000);
      if (entry) used.add(entry.id);
      out.push({ kind: "message", at: m.createdAt, m, entry });
    }
    for (const e of ticket.timeEntries) if (!used.has(e.id)) out.push({ kind: "activity", at: e.createdAt ?? `${e.workDate}T12:00:00`, e });
    return out.sort((a, b) => a.at.localeCompare(b.at));
  }, [ticket, t]);

  const isClient = (i: Item) => i.kind === "opening" || (i.kind === "message" && i.m.visibility === "public");
  const isActivity = (i: Item) => i.kind === "activity" || (i.kind === "message" && !!i.entry);
  const match = (i: Item) => filter === "all" || (filter === "client" ? isClient(i)
    : filter === "internal" ? i.kind === "message" && i.m.visibility === "internal" : isActivity(i));
  const shown = items.filter(match);
  const hidden = !expanded && shown.length > COLLAPSE_AFTER ? shown.length - COLLAPSE_AFTER + 1 : 0;
  const visible = hidden ? shown.slice(hidden) : shown;
  const count = (f: Filter) => items.filter((i) => f === "all" || (f === "client" ? isClient(i)
    : f === "internal" ? i.kind === "message" && i.m.visibility === "internal" : isActivity(i))).length;

  return (
    <Card className="p-5" aria-label={t("title")}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-[12rem] flex-1"><PanelHeader icon={MessagesSquare} title={t("title")} /></div>
        <Segmented<Filter> size="sm" label={t("filter")} value={filter} onChange={(f) => { setFilter(f); setExpanded(false); }}
          options={(["all", "client", "internal", "activity"] as const).map((f) => ({ value: f, label: t(`filters.${f}`), count: count(f) }))} />
      </div>

      {shown.length === 0 ? <EmptyState compact icon={MessagesSquare} title={t("empty")} /> : (
        <ol className="mt-4 space-y-1">
          {hidden > 0 && (
            <li>
              <button type="button" onClick={() => setExpanded(true)}
                className="mb-2 flex w-full items-center justify-center gap-2 rounded-ax-sm border border-dashed border-ax-border py-2 text-xs text-ax-muted transition-colors hover:border-ax-border-strong hover:text-ax-text">
                <ChevronUp aria-hidden className="size-3.5" />{t("showEarlier", { n: hidden })}
              </button>
            </li>
          )}
          {visible.map((i) => {
            if (i.kind === "activity") return <Activity key={`a${i.e.id}`} e={i.e} when={when(i.at)} mine={i.e.identityId === meId} />;
            if (i.kind === "opening") return (
              <Entry key="opening" name={i.name} role={t("role.contact")} when={when(i.at)} tag={<Tag icon={Globe}>{t("opening")}</Tag>}>
                <RichText text={ticket.description!} />
              </Entry>
            );
            const m = i.m;
            const internal = m.visibility === "internal";
            const name = m.authorId === meId ? t("you") : m.authorName ?? t(`role.${m.authorType as "user"}`);
            return (
              <Entry key={m.id} name={name} avatarName={m.authorName ?? name} role={t(`role.${m.authorType as "user"}`)} when={when(m.createdAt)} internal={internal}
                tag={internal ? <Tag icon={Lock} tone="warning">{t("internal")}</Tag> : m.authorType !== "contact" ? <Tag icon={Globe}>{t("public")}</Tag> : null}>
                <RichText text={m.body} />
                {i.entry && (
                  <p className="mt-2 inline-flex items-center gap-2 rounded-full border border-ax-border bg-ax-bg px-2.5 py-1 text-xs text-ax-muted">
                    <Timer aria-hidden className="size-3.5 text-ax-accent" />
                    {t("loggedWith", { time: formatDuration(i.entry.minutes) })}
                    <span className={`rounded-full px-1.5 py-px text-[11px] font-medium ${i.entry.billable ? "bg-ax-success/12 text-ax-success" : "bg-ax-surface-3 text-ax-muted"}`}>
                      {t(i.entry.billable ? "billable" : "nonBillable")}
                    </span>
                  </p>
                )}
                {!!m.attachments?.length && (
                  <ul className="mt-2 flex flex-wrap gap-2">
                    {m.attachments.map((a) => (
                      <li key={a.id}>
                        <a href={api.url(`tickets/${ticket.id}/attachments/${a.id}`)} download={a.fileName}
                          className="inline-flex max-w-64 items-center gap-2 rounded-ax-sm border border-ax-border bg-ax-bg px-2.5 py-1.5 text-xs transition-colors hover:border-ax-border-strong">
                          <Paperclip aria-hidden className="size-3.5 flex-none text-ax-muted" />
                          <span className="truncate">{a.fileName}</span>
                          <span className="flex-none text-ax-subtle">{formatBytes(a.sizeBytes)}</span>
                          <Download aria-hidden className="size-3.5 flex-none text-ax-muted" />
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
              </Entry>
            );
          })}
        </ol>
      )}
    </Card>
  );
}

function Tag({ icon: Icon, tone, children }: { icon: typeof Lock; tone?: "warning"; children: React.ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${tone === "warning" ? "bg-ax-warning/12 text-ax-warning" : "bg-ax-surface-2 text-ax-muted"}`}>
      <Icon aria-hidden className="size-3" />{children}
    </span>
  );
}

function Entry({ name, avatarName, role, when, tag, internal, children }:
  { name: string; avatarName?: string; role: string; when: string; tag?: React.ReactNode; internal?: boolean; children: React.ReactNode }) {
  return (
    <li className={`flex gap-3 rounded-ax-lg px-3 py-3 ${internal ? "border border-ax-warning/25 bg-ax-warning/[0.045] shadow-[inset_3px_0_0_var(--ax-warning)]" : "hover:bg-ax-surface-2/40"}`}>
      <Avatar name={avatarName ?? name} size={32} />
      <div className="min-w-0 flex-1">
        <header className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <span className={`font-semibold ${internal ? "text-ax-warning" : ""}`}>{name}</span>
          <span className="text-xs text-ax-muted">{role}</span>
          <span aria-hidden className="text-ax-subtle">·</span>
          <span className="text-xs text-ax-muted">{when}</span>
          {tag && <span className="ml-auto">{tag}</span>}
        </header>
        <div className="mt-1 text-sm text-ax-text/95">{children}</div>
      </div>
    </li>
  );
}

function Activity({ e, when, mine }: { e: TimeEntry; when: string; mine: boolean }) {
  const t = useTranslations("desk.workspace.history");
  return (
    <li className="flex items-start gap-3 px-3 py-2">
      <span className="grid size-8 flex-none place-items-center rounded-full border border-ax-border bg-ax-surface-2 text-ax-accent">
        <Timer aria-hidden className="size-4" />
      </span>
      <div className="min-w-0 flex-1 text-sm">
        <p className="text-ax-muted">
          {t.rich("activity", {
            name: mine ? t("you") : e.authorName ?? "—", time: formatDuration(e.minutes),
            b: (c) => <span className="font-medium text-ax-text">{c}</span>,
          })}
          <span className={`ml-2 rounded-full px-2 py-0.5 text-[11px] font-medium ${e.billable ? "bg-ax-success/12 text-ax-success" : "bg-ax-surface-3 text-ax-muted"}`}>
            {t(e.billable ? "billable" : "nonBillable")}
          </span>
          <span className="ml-2 text-xs">{when}</span>
        </p>
        {e.description && <p className="mt-0.5 line-clamp-2 text-ax-text/90">{e.description}</p>}
      </div>
    </li>
  );
}
