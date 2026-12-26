"use client";

import { CircleCheck } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { btn, Empty, ghostBtn } from "@/components/desk/ui";
import { Card, EmptyState, Skeleton } from "@/components/ui/primitives";
import { Link, useRouter } from "@/i18n/navigation";
import type { Recommendation } from "@/lib/ai-center/api";
import { api } from "@/lib/desk/api";
import { Shell, Soon, useErrorLabel, useLoad } from "./common";

const AREA = { feedback: "/ai/feedback", knowledge: "/ai/knowledge", activity: "/ai/activity" } as const;
const TONE = { high: "bg-ax-danger/15 text-ax-danger", medium: "bg-ax-warning/15 text-ax-warning", low: "bg-ax-surface-3 text-ax-muted" } as const;

export function Insights() {
  const t = useTranslations("aiCenter.insights");
  const tc = useTranslations("aiCenter");
  const { data, failed, reload } = useLoad<{ items: Recommendation[] }>("ai/center/recommendations");
  const open = data?.items.filter((i) => !i.decision) ?? [];
  const decided = data?.items.filter((i) => i.decision) ?? [];
  const list = (items: Recommendation[]) => <ul className="space-y-3">{items.map((i) => <li key={i.id}><Item i={i} onChanged={reload} /></li>)}</ul>;
  return (
    <Shell>
      <p className="mb-4 max-w-3xl text-sm text-ax-muted">{t("lead")}</p>
      {failed ? <Empty>{tc("loadError")}</Empty> : !data ? <Skeleton className="h-40 w-full rounded-ax-xl" />
        : !open.length ? <Card><EmptyState icon={CircleCheck} title={t("none")} body={t("noneBody")} /></Card> : list(open)}
      {!!decided.length && (
        <section className="mt-6">
          <h2 className="mb-3 text-[15px] font-semibold">{t("decided")}</h2>
          {list(decided)}
        </section>
      )}
      <Soon items={[{ title: t("soon.gaps.title"), body: t("soon.gaps.body") }]} />
    </Shell>
  );
}

function Item({ i, onChanged }: { i: Recommendation; onChanged: () => void }) {
  const t = useTranslations("aiCenter.insights");
  const format = useFormatter();
  const router = useRouter();
  const errorLabel = useErrorLabel();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const day = (v: string) => format.dateTime(new Date(v), { dateStyle: "short" });
  const title = t(`items.${i.key}.title`);
  const evidence = `${t(`items.${i.key}.evidence`, { n: i.count })}${i.key === "failures" ? ` ${errorLabel(i.detail)}.` : ""}`;
  const d = i.decision;

  async function decide(action: "approve" | "reject" | "postpone" | "task" | "forward" | "reopen") {
    setBusy(true); setFailed(false);
    try {
      await api.post("ai/center/recommendations/decision", { key: i.id, action, title, description: `${evidence}\n${t(`items.${i.key}.action`)}` });
      if (action === "forward") return router.push(`/ai/training?topic=${encodeURIComponent(`${title}: ${evidence}`)}`);
      onChanged();
    } catch { setFailed(true); }
    setBusy(false);
  }
  const action = (key: Parameters<typeof decide>[0], className = ghostBtn) =>
    <button type="button" className={className} disabled={busy} onClick={() => void decide(key)}>{t(`act.${key}`)}</button>;

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${TONE[i.impact]}`}>{t(`impact.${i.impact}`)}</span>
        <h2 className="min-w-0 flex-1 text-[15px] font-semibold">{title}</h2>
      </div>
      <p className="mt-2 text-sm">{evidence}
        {i.firstAt && i.lastAt && <span className="text-ax-muted"> {t("period", { from: day(i.firstAt), to: day(i.lastAt) })}</span>}</p>
      <p className="mt-1 text-sm text-ax-muted">{t(`items.${i.key}.action`)}</p>
      {d && (
        <p className="mt-2 text-sm font-medium">
          {t(`status.${d.status}`, { until: d.until ? day(d.until) : "" })} · <span className="text-ax-muted">{d.by ?? "—"}, {day(d.at)}</span>
          {d.ticket && <> · <Link href={`/tickets/${d.ticket.id}`} className="text-ax-accent hover:underline">#{d.ticket.number}</Link></>}
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <Link href={AREA[i.area]} className={ghostBtn}>{t(`open.${i.area}`)}</Link>
        {d ? action("reopen") : <>{action("approve", btn)}{action("task")}{action("forward")}{action("postpone")}{action("reject")}</>}
      </div>
      {failed && <p role="alert" className="mt-2 text-sm text-ax-danger">{t("error")}</p>}
    </Card>
  );
}
