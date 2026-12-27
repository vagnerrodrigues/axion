"use client";

import { useTranslations } from "next-intl";
import { AvatarMark } from "@/components/avatar/AvatarMark";
import { Shell, TrainingTabs } from "./common";
import { Teach } from "./Teach";

export function Training() {
  const tt = useTranslations("aiCenter.trainingTabs");
  return (
    <Shell>
      <TrainingTabs />
      <div className="mb-4 flex items-center gap-4">
        <AvatarMark className="size-18 flex-none rounded-full ring-1 ring-ax-info/30" />
        <h2 className="text-lg font-semibold">{tt("title")}</h2>
      </div>
      <Teach />
    </Shell>
  );
}
