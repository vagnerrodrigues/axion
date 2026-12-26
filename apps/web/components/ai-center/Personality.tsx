"use client";

import { useTranslations } from "next-intl";
import { AxionAIAvatar } from "@/components/ai-avatar/AxionAIAvatar";
import { useMe } from "@/components/desk/AppShell";
import { Empty, ghostBtn } from "@/components/desk/ui";
import { Card, Skeleton } from "@/components/ui/primitives";
import { Link } from "@/i18n/navigation";
import type { Governance } from "@/lib/ai-center/api";
import { Shell, Soon, useLoad } from "./common";

export function Personality() {
  const t = useTranslations("aiCenter.personality");
  const tc = useTranslations("aiCenter");
  const me = useMe();
  const { data, failed } = useLoad<Governance>("ai/center/governance");
  return (
    <Shell>
      <p className="mb-4 max-w-3xl text-sm text-ax-muted">{t("lead")}</p>
      {failed ? <Empty>{tc("loadError")}</Empty> : !data ? <Skeleton className="h-40 w-full rounded-ax-xl" /> : (
        <Card className="flex flex-wrap items-center gap-6 p-5">
          <AxionAIAvatar size={120} quality="low" className="overflow-hidden rounded-full ring-1 ring-ax-info/30" />
          <div className="min-w-0 flex-1">
            <p className="text-xs text-ax-muted">{t("name")}</p>
            <p className="text-lg font-semibold">{data.production.assistantName ?? t("noName")}</p>
            <p className="mt-3 text-sm text-ax-muted">{t("fixed")}</p>
            <div className="mt-4 flex flex-wrap gap-2">
              {me.role === "admin" && <Link href="/settings" className={ghostBtn}>{t("changeName")}</Link>}
              <Link href="/ai/training/rules" className={ghostBtn}>{t("rules", { n: data.production.rules.active })}</Link>
            </div>
          </div>
        </Card>
      )}
      <Soon items={(["tone", "limits", "scoped", "preview"] as const).map((k) => ({ title: t(`soon.${k}.title`), body: t(`soon.${k}.body`) }))} />
    </Shell>
  );
}
