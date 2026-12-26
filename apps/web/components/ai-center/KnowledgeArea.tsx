"use client";

import { BookOpen } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { btn, Empty } from "@/components/desk/ui";
import { Card, Skeleton } from "@/components/ui/primitives";
import { Link } from "@/i18n/navigation";
import type { Knowledge } from "@/lib/ai-center/api";
import { Shell, Soon, useLoad } from "./common";

export function KnowledgeArea() {
  const t = useTranslations("aiCenter.knowledge");
  const tc = useTranslations("aiCenter");
  const format = useFormatter();
  const { data, failed } = useLoad<Knowledge>("ai/center/knowledge");
  return (
    <Shell actions={<Link href="/knowledge" className={btn}>{t("open")}</Link>}>
      <p className="mb-4 max-w-3xl text-sm text-ax-muted">{t("lead")}</p>
      {failed ? <Empty>{tc("loadError")}</Empty> : !data ? <Skeleton className="h-40 w-full rounded-ax-xl" /> : (
        <Card className="p-5">
          <p className="inline-flex items-center gap-2 text-sm font-medium"><BookOpen aria-hidden className="size-4 text-ax-info" />{t(data.semantic ? "semanticOn" : "semanticOff")}</p>
          <dl className="mt-4 grid grid-cols-2 gap-4 md:grid-cols-3">
            {(["published", "public", "drafts", "archived", "indexed", "stale"] as const).map((k) => (
              <div key={k}>
                <dt className="text-xs text-ax-muted">{t(`counts.${k}`, { days: data.staleDays })}</dt>
                <dd className="mt-1 text-xl font-semibold tabular-nums">{format.number(data[k])}</dd>
              </div>
            ))}
          </dl>
          {data.indexErrors > 0 && <p role="alert" className="mt-4 text-sm text-ax-danger">{t("indexErrors", { n: data.indexErrors })}</p>}
          {data.lastUpdatedAt && <p className="mt-4 text-xs text-ax-muted">{t("lastUpdated", { when: format.dateTime(new Date(data.lastUpdatedAt), { dateStyle: "short", timeStyle: "short" }) })}</p>}
        </Card>
      )}
      <Soon items={(["upload", "collections", "versions", "duplicates"] as const).map((k) => ({ title: t(`soon.${k}.title`), body: t(`soon.${k}.body`) }))} />
    </Shell>
  );
}
