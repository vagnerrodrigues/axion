"use client";

import { ThumbsDown, ThumbsUp } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { btn, Empty, ghostBtn } from "@/components/desk/ui";
import { Card, Skeleton } from "@/components/ui/primitives";
import type { FeedbackItem, FeedbackList } from "@/lib/ai-center/api";
import { api } from "@/lib/desk/api";
import { Shell } from "./common";
import { GuidanceForm } from "./GuidanceForm";

export function Feedback() {
  const t = useTranslations("aiCenter.feedback");
  const tc = useTranslations("aiCenter");
  const [filter, setFilter] = useState<"pending" | "all">("pending");
  const [data, setData] = useState<FeedbackList | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => api.get<FeedbackList>(`ai/center/feedback?filter=${filter}`).then((d) => { setData(d); setFailed(false); }, () => setFailed(true)), [filter]);
  useEffect(() => { void load(); }, [load]);

  return (
    <Shell>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div role="group" aria-label={t("filter")} className="flex rounded-ax-sm border border-ax-border p-0.5">
          {(["pending", "all"] as const).map((f) => (
            <button key={f} type="button" aria-pressed={f === filter} onClick={() => { setData(null); setFilter(f); }}
              className={`h-7 rounded-[6px] px-2.5 text-xs font-medium ${f === filter ? "bg-ax-surface-3 text-ax-text" : "text-ax-muted hover:text-ax-text"}`}>{t(f)}</button>
          ))}
        </div>
        {data && <p className="text-sm tabular-nums text-ax-muted">{t("summary", data.summary)}</p>}
      </div>
      {failed ? <Empty>{tc("loadError")}</Empty>
        : !data ? <Skeleton className="h-48 w-full rounded-ax-xl" />
          : !data.items.length ? <Empty>{t(filter === "pending" ? "emptyPending" : "empty")}</Empty>
            : <ul className="space-y-3">{data.items.map((f) => <li key={f.id}><Item f={f} onChanged={load} /></li>)}</ul>}
    </Shell>
  );
}

function Item({ f, onChanged }: { f: FeedbackItem; onChanged: () => void }) {
  const t = useTranslations("aiCenter.feedback");
  const format = useFormatter();
  const [teaching, setTeaching] = useState(false);
  const [failed, setFailed] = useState(false);
  const Icon = f.helped ? ThumbsUp : ThumbsDown;
  const reviewed = () => { setFailed(false); api.post(`ai/center/feedback/${f.id}/reviewed`, {}).then(onChanged, () => setFailed(true)); };
  return (
    <Card as="article" className="p-5">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm">
        <span className={`inline-flex items-center gap-1.5 font-medium ${f.helped ? "text-ax-success" : "text-ax-warning"}`}><Icon aria-hidden className="size-4" />{t(f.helped ? "helped" : "notHelped")}</span>
        <span className="text-xs text-ax-muted">{f.person ?? "—"} · {t(f.audience)}</span>
        <time dateTime={f.createdAt} className="text-xs text-ax-muted sm:ml-auto">{format.dateTime(new Date(f.createdAt), { dateStyle: "short", timeStyle: "short" })}</time>
      </div>
      <dl className="mt-3 grid gap-2 text-sm">
        <Text label={t("question")} value={f.question} />
        <Text label={t("answer")} value={f.answer.replaceAll("**", "")} />
        {f.correction && <Text label={t("correction")} value={f.correction} strong />}
      </dl>
      {teaching ? (
        <div className="mt-4 border-t border-ax-border pt-4">
          <GuidanceForm feedbackId={f.id} initial={{ title: f.question.slice(0, 120), content: f.correction ?? "", audience: f.audience, active: true }}
            onSaved={() => { setTeaching(false); onChanged(); }} onCancel={() => setTeaching(false)} />
        </div>
      ) : !f.helped && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" className={btn} onClick={() => setTeaching(true)}>{t("teach")}</button>
          {f.reviewedAt ? <span className="text-xs text-ax-muted">{t("done")}</span> : <button type="button" className={ghostBtn} onClick={reviewed}>{t("dismiss")}</button>}
        </div>
      )}
      {failed && <p role="alert" className="mt-2 text-sm text-ax-danger">{t("error")}</p>}
    </Card>
  );
}

function Text({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div>
      <dt className="text-xs text-ax-muted">{label}</dt>
      <dd className={`max-h-48 overflow-y-auto whitespace-pre-wrap break-words ${strong ? "font-medium" : ""}`}>{value}</dd>
    </div>
  );
}
