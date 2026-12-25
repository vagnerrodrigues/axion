"use client";

import { Timer } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Card, PanelHeader, Skeleton } from "@/components/ui/primitives";
import { api, type TicketStatusTime } from "@/lib/desk/api";
import { formatTotal } from "@/lib/desk/duration";
import { statusTone } from "./parts";

const REFRESH_MS = 60_000;

/** Quanto tempo o chamado ficou em cada status. O status atual continua contando. */
export function StatusTimePanel({ ticketId, refreshKey }: { ticketId: string; refreshKey: number }) {
  const t = useTranslations("desk.workspace.statusTime");
  const ts = useTranslations("desk.status");
  const [data, setData] = useState<TicketStatusTime | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    const load = () => api.get<TicketStatusTime>(`tickets/${ticketId}/status-time`).then((d) => { if (alive) { setData(d); setFailed(false); } }, () => alive && setFailed(true));
    void load();
    const timer = setInterval(() => { if (document.visibilityState === "visible") void load(); }, REFRESH_MS);
    return () => { alive = false; clearInterval(timer); };
  }, [ticketId, refreshKey]);

  const value = (s: TicketStatusTime["statuses"][number]) => (data!.hasCalendar ? s.businessMinutes : s.minutes);
  const max = data ? Math.max(1, ...data.statuses.map(value)) : 1;
  return (
    <Card className="p-5" aria-label={t("title")}>
      <PanelHeader icon={Timer} title={t("title")} />
      {!data ? failed ? <p className="mt-3 text-sm text-ax-muted">{t("error")}</p> : <Skeleton className="mt-3 h-24 rounded-ax-sm" /> : (
        <>
          <ul className="mt-3 space-y-3">
            {data.statuses.map((s) => (
              <li key={s.status} className="text-sm">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="flex min-w-0 items-center gap-2"><span aria-hidden className={`size-2 flex-none rounded-full ${statusTone(s.status).dot}`} /><span className="truncate">{ts(s.status)}</span>
                    {s.current && <span className="rounded-full bg-ax-accent/15 px-1.5 text-[11px] font-medium text-ax-accent">{t("current")}</span>}</span>
                  <b className="flex-none font-semibold tabular-nums">{formatTotal(value(s))}</b>
                </div>
                <div aria-hidden className="mt-1.5 h-1.5 rounded-full bg-ax-surface-3"><div className="h-full rounded-full bg-ax-accent" style={{ width: `${(value(s) / max) * 100}%` }} /></div>
                <p className="mt-1 text-[11px] text-ax-subtle">
                  {[data.hasCalendar && t("elapsed", { time: formatTotal(s.minutes) }), s.entries > 1 && t("entries", { n: s.entries }), s.estimated && t("estimated")].filter(Boolean).join(" · ")}
                </p>
              </li>
            ))}
          </ul>
          <p className="mt-3 border-t border-ax-border pt-2.5 text-[11px] text-ax-subtle">{t(data.hasCalendar ? "legend" : "legendPlain")}</p>
        </>
      )}
    </Card>
  );
}
