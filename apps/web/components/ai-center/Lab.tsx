"use client";

import { useTranslations } from "next-intl";
import { AxionAIAvatar } from "@/components/ai-avatar/AxionAIAvatar";
import { Card } from "@/components/ui/primitives";
import { Shell, Soon } from "./common";

export function Lab() {
  const t = useTranslations("aiCenter.lab");
  return (
    <Shell>
      <Card className="flex flex-wrap items-center gap-6 p-5">
        <AxionAIAvatar size={120} quality="low" className="overflow-hidden rounded-full ring-1 ring-ax-info/30" />
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-semibold">{t("title")}</h2>
          <p className="mt-2 max-w-xl text-sm text-ax-muted">{t("lead")}</p>
        </div>
      </Card>
      <Soon items={(["sandbox", "simulate", "rate", "compare"] as const).map((k) => ({ title: t(`soon.${k}.title`), body: t(`soon.${k}.body`) }))} />
    </Shell>
  );
}
