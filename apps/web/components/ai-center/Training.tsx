"use client";

import { useTranslations } from "next-intl";
import { AxionAIAvatar } from "@/components/ai-avatar/AxionAIAvatar";
import { Shell, Soon, TrainingTabs } from "./common";
import { Teach } from "./Teach";

export function Training() {
  const t = useTranslations("aiCenter.rules");
  const tt = useTranslations("aiCenter.trainingTabs");
  return (
    <Shell>
      <TrainingTabs />
      <div className="mb-4 flex items-center gap-4">
        <AxionAIAvatar size={72} quality="low" className="flex-none overflow-hidden rounded-full ring-1 ring-ax-info/30" />
        <h2 className="text-lg font-semibold">{tt("title")}</h2>
      </div>
      <Teach />
      <Soon items={(["documents", "examples", "urls"] as const).map((k) => ({ title: t(`soon.${k}.title`), body: t(`soon.${k}.body`) }))} />
    </Shell>
  );
}
