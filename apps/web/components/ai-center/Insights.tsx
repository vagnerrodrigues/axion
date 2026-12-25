"use client";

import { CircleCheck } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { Empty, ghostBtn } from "@/components/desk/ui";
import { Card, EmptyState, Skeleton } from "@/components/ui/primitives";
import { Link } from "@/i18n/navigation";
import type { Insight } from "@/lib/ai-center/api";
import { Shell, Soon, useErrorLabel, useLoad } from "./common";

const AREA = { feedback: "/ai/feedback", knowledge: "/ai/knowledge", activity: "/ai/activity" } as const;
const TONE = { high: "bg-ax-danger/15 text-ax-danger", medium: "bg-ax-warning/15 text-ax-warning", low: "bg-ax-surface-3 text-ax-muted" } as const;

export function Insights() {
  const t = useTranslations("aiCenter.insights");
  const tc = useTranslations("aiCenter");
  const format = useFormatter();
  const errorLabel = useErrorLabel();
  const { data, failed } = useLoad<{ items: Insight[] }>("ai/center/insights");
  const day = (v: string) => format.dateTime(new Date(v), { dateStyle: "short" });
  return (
    <Shell>
      <p className="mb-4 max-w-3xl text-sm text-ax-muted">{t("lead")}</p>
      {failed ? <Empty>{tc("loadError")}</Empty> : !data ? <Skeleton className="h-40 w-full rounded-ax-xl" />
        : !data.items.length ? <Card><EmptyState icon={CircleCheck} title={t("none")} body={t("noneBody")} /></Card> : (
          <ul className="space-y-3">
            {data.items.map((i) => (
              <li key={`${i.key}-${i.detail ?? ""}`}>
                <Card className="p-5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${TONE[i.impact]}`}>{t(`impact.${i.impact}`)}</span>
                    <h2 className="min-w-0 flex-1 text-[15px] font-semibold">{t(`items.${i.key}.title`)}</h2>
                  </div>
                  <p className="mt-2 text-sm">{t(`items.${i.key}.evidence`, { n: i.count })}{i.key === "failures" ? ` ${errorLabel(i.detail)}.` : ""}
                    {i.firstAt && i.lastAt && <span className="text-ax-muted"> {t("period", { from: day(i.firstAt), to: day(i.lastAt) })}</span>}</p>
                  <p className="mt-1 text-sm text-ax-muted">{t(`items.${i.key}.action`)}</p>
                  <Link href={AREA[i.area]} className={`${ghostBtn} mt-3 inline-block`}>{t(`open.${i.area}`)}</Link>
                </Card>
              </li>
            ))}
          </ul>
        )}
      <Soon items={(["workflow", "gaps"] as const).map((k) => ({ title: t(`soon.${k}.title`), body: t(`soon.${k}.body`) }))} />
    </Shell>
  );
}
