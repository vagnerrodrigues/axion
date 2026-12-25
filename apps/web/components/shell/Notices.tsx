"use client";

import { AtSign, Bell, CircleDot, Clock3, FilePlus2, Inbox, MessageSquareReply, ListTodo, Megaphone, Sparkles, TriangleAlert, type LucideIcon } from "lucide-react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { usePopover } from "@/components/desk/ticket/parts";
import { useFailure } from "@/components/flow/common";
import { useRouter } from "@/i18n/navigation";
import { api } from "@/lib/desk/api";
import type { Notice, Notices as Data } from "@/lib/flow";

const KINDS: Record<string, { key: "notify" | "task" | "overdue" | "failed" | "approval" | "mention" | "opened" | "reply" | "status"; icon: LucideIcon; tone: string }> = {
  "flow.notify": { key: "notify", icon: Megaphone, tone: "text-ax-info" }, "flow.task": { key: "task", icon: ListTodo, tone: "text-ax-accent" },
  "flow.task_overdue": { key: "overdue", icon: Clock3, tone: "text-ax-warning" }, "flow.failed": { key: "failed", icon: TriangleAlert, tone: "text-ax-danger" },
  mention: { key: "mention", icon: AtSign, tone: "text-ax-accent" },
  "ticket.opened": { key: "opened", icon: FilePlus2, tone: "text-ax-info" }, "ticket.reply": { key: "reply", icon: MessageSquareReply, tone: "text-ax-accent" },
  "ticket.status": { key: "status", icon: CircleDot, tone: "text-ax-success" },
  "flow.approval": { key: "approval", icon: Sparkles, tone: "text-ax-accent" },
};

export interface NoticesState { data: Data | null; markRead: (ids?: string[]) => void; reload: () => void }

/** Avisos da pessoa: uma consulta por minuto com a aba visível, compartilhada pelos botões da tela. */
export function useNotices(on: boolean): NoticesState {
  const [data, setData] = useState<Data | null>(null);
  const reload = useCallback(() => { api.get<Data>("notifications").then(setData, () => {}); }, []);
  useEffect(() => {
    if (!on) return;
    let alive = true;
    const tick = () => { if (document.visibilityState === "visible") api.get<Data>("notifications").then((d) => alive && setData(d), () => {}); };
    tick();
    const timer = setInterval(tick, 60_000);
    document.addEventListener("visibilitychange", tick);
    return () => { alive = false; clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
  }, [on]);
  const markRead = useCallback((ids?: string[]) => { api.post("notifications/read", ids ? { ids } : {}).then(reload, () => {}); }, [reload]);
  return { data, markRead, reload };
}

/** Caixa de avisos (barra lateral, topo do celular e cabeçalho do portal). `readOnly`: no modo suporte nada é marcado como lido. */
export function NoticesButton({ state, side, readOnly, onNavigate }: { state: NoticesState; side: "left" | "right" | "end"; readOnly?: boolean; onNavigate?: () => void }) {
  const t = useTranslations("notices");
  const [open, setOpen, box] = usePopover();
  const router = useRouter();
  const n = state.data?.unread ?? 0;
  function go(x: Notice) {
    if (!x.readAt && !readOnly) state.markRead([x.id]);
    setOpen(false);
    if (x.link) { onNavigate?.(); router.push(x.link); }
  }
  return (
    <div ref={box} className="relative">
      <button type="button" aria-haspopup="dialog" aria-expanded={open} aria-label={n ? t("labelN", { n }) : t("title")} title={t("title")}
        onClick={() => { if (!open) state.reload(); setOpen(!open); }}
        className="relative grid size-9 place-items-center rounded-ax-sm text-ax-muted transition-colors hover:bg-ax-surface-2 hover:text-ax-text">
        {side === "end" ? <Bell aria-hidden className="size-[19px]" /> : <Inbox aria-hidden className="size-[18px]" />}
        {n > 0 && <span className="absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-ax-accent px-1 text-[10px] font-bold tabular-nums text-ax-accent-contrast">{n > 99 ? "99+" : n}</span>}
      </button>
      {open && (
        <div role="dialog" aria-label={t("title")} className={`ax-enter z-50 overflow-hidden rounded-ax-lg border border-ax-border bg-ax-surface shadow-ax-pop ${side === "left" ? "absolute left-0 top-full mt-2 w-[min(80vw,380px)]" : side === "end" ? "fixed inset-x-3 top-16 sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-[380px]" : "fixed inset-x-3 top-14"}`}>
          <div className="flex items-center justify-between gap-3 border-b border-ax-border px-4 py-3">
            <p className="text-sm font-semibold">{t("title")}</p>
            {n > 0 && !readOnly && <button type="button" className="text-xs text-ax-accent hover:underline" onClick={() => state.markRead()}>{t("readAll")}</button>}
          </div>
          {!state.data?.items.length ? <p className="px-4 py-6 text-sm text-ax-muted">{t("empty")}</p>
            : <ul className="max-h-[60vh] overflow-y-auto p-1.5">{state.data.items.map((x) => <li key={x.id}><NoticeItem x={x} onOpen={() => go(x)} /></li>)}</ul>}
        </div>
      )}
    </div>
  );
}

export function NoticeItem({ x, onOpen }: { x: Notice; onOpen: () => void }) {
  const t = useTranslations("notices");
  const ts = useTranslations("portal.status");
  const failure = useFailure();
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const K = KINDS[x.kind] ?? KINDS["flow.notify"]!;
  const where = [x.data.caseNumber != null ? `#${x.data.caseNumber}` : x.data.ticketNumber != null ? `#${x.data.ticketNumber}` : null, x.data.flowName !== x.title ? x.data.flowName : null].filter(Boolean).join(" · ");
  const status = (x.data as { status?: string }).status;
  const body = x.kind === "ticket.status" && status ? ts(status as "open") : x.kind === "flow.failed" ? [x.body, x.data.error && failure(x.data.error)].filter(Boolean).join(": ") : x.body;
  return (
    <button type="button" onClick={onOpen} className={`flex w-full gap-3 rounded-ax-sm px-3 py-2.5 text-left hover:bg-ax-surface-2 ${x.readAt ? "opacity-65" : ""}`}>
      <K.icon aria-hidden className={`mt-0.5 size-4 flex-none ${K.tone}`} />
      <span className="min-w-0 flex-1 text-sm">
        <span className="flex items-baseline justify-between gap-2 text-xs text-ax-muted"><span>{t(`kind.${K.key}`)}</span><time dateTime={x.createdAt} className="whitespace-nowrap">{format.relativeTime(new Date(x.createdAt), now)}</time></span>
        <span className={`block ${x.readAt ? "" : "font-medium"}`}>{x.title}</span>
        {body && <span className="line-clamp-2 block whitespace-pre-line text-ax-muted">{body}</span>}
        {where && <span className="block text-xs text-ax-subtle">{where}</span>}
      </span>
      {!x.readAt && <span className="mt-1.5 size-2 flex-none rounded-full bg-ax-accent"><span className="sr-only">{t("unread")}</span></span>}
    </button>
  );
}
