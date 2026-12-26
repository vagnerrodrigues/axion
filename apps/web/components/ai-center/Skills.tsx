"use client";

import { Bot, Eye, HandHelping, Lock } from "lucide-react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { useState } from "react";
import { Empty, ghostBtn } from "@/components/desk/ui";
import { Card, Skeleton } from "@/components/ui/primitives";
import { Link } from "@/i18n/navigation";
import { AREAS, isSkill, type Period, type SkillRow, type Skills as Data } from "@/lib/ai-center/api";
import { Agents } from "./Agents";
import { SkillManage } from "./SkillSettings";
import { DemoNote, PeriodPicker, Shell, useLoad, usePercent } from "./common";

export function Skills() {
  const t = useTranslations("aiCenter");
  const [days, setDays] = useState<Period>(30);
  const { data, failed, reload } = useLoad<Data>(`ai/center/skills?days=${days}`);
  const used = data?.items.filter((s) => s.uses > 0).length ?? 0;
  return (
    <Shell actions={<PeriodPicker value={days} onChange={setDays} />}>
      {failed ? <Empty>{t("loadError")}</Empty> : !data ? <Skeleton className="h-64 w-full rounded-ax-xl" /> : (
        <>
          {data.demo && <DemoNote />}
          <p className="mb-5 text-sm"><span className="font-semibold">{t("skills.count", { n: data.items.length })}</span>{" "}
            <span className="text-ax-muted">{t("skills.used", { n: used, days: data.days })}</span></p>
          <div className="space-y-7">
            {AREAS.map((a) => {
              const items = data.items.filter((s) => s.area === a);
              return items.length > 0 && (
                <section key={a} aria-labelledby={`area-${a}`}>
                  <h2 id={`area-${a}`} className="mb-3 text-[15px] font-semibold tracking-tight">{t(`areas.${a}`)}</h2>
                  <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{items.map((s) => <SkillCard key={s.key} s={s} onChange={reload} />)}</div>
                </section>
              );
            })}
          </div>
        </>
      )}
      <Agents />
    </Shell>
  );
}

function SkillCard({ s, onChange }: { s: SkillRow; onChange: () => void }) {
  const t = useTranslations("aiCenter");
  const [open, setOpen] = useState(false);
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const pct = usePercent();
  const decided = s.decisions ? s.decisions.approved + s.decisions.rejected : 0;
  const Icon = { reads: Eye, proposes: HandHelping, acts: Bot }[s.autonomy];
  return (
    <Card as="article" className="flex flex-col p-4">
      <div className="flex flex-wrap gap-1.5 text-[11px] font-medium">
        <span className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 ${s.autonomy === "reads" ? "bg-ax-surface-3 text-ax-muted" : "bg-ax-accent/15 text-ax-accent"}`}>
          <Icon aria-hidden className="size-3" />{t(`autonomy.${s.autonomy}`)}
        </span>
        {s.audiences.map((a) => <span key={a} className="rounded bg-ax-surface-3 px-1.5 py-0.5 text-ax-muted">{t(`skills.audiences.${a}`)}</span>)}
        {!s.active && <span className="rounded bg-ax-warning/15 px-1.5 py-0.5 text-ax-warning">{t("skillSettings.off")}</span>}
        {s.managersOnly && <span className="inline-flex items-center gap-1 rounded bg-ax-surface-3 px-1.5 py-0.5 text-ax-muted"><Lock aria-hidden className="size-3" />{t("skills.managersOnly")}</span>}
      </div>
      <h3 className="mt-2.5 text-sm font-semibold">{isSkill(s.key) ? t(`skill.${s.key}.name`) : s.key}</h3>
      {isSkill(s.key) && <p className="mt-1 text-xs leading-relaxed text-ax-muted">{t(`skill.${s.key}.desc`)}</p>}
      <div className="mt-auto flex flex-wrap items-end justify-between gap-2 pt-4 text-xs">
        <div>
          {s.uses > 0
            ? <Link href={`/ai/activity?skill=${s.key}`} className="font-medium text-ax-accent hover:underline">{t("skills.uses", { n: s.uses })}</Link>
            : <span className="text-ax-muted">{t("skills.unused")}</span>}
          {s.lastUsedAt && <span className="text-ax-muted"> · {format.relativeTime(new Date(s.lastUsedAt), now)}</span>}
          {s.autoApplied > 0 && <p className="mt-0.5 text-ax-muted">{t("skills.autoApplied", { n: s.autoApplied })}</p>}
          {decided > 0 && <p className="mt-0.5 text-ax-muted">{t("skills.approved", { pct: pct(s.decisions!.approved, decided), n: decided })}</p>}
        </div>
        <span className="text-ax-muted">{t("skills.since", { date: format.dateTime(new Date(`${s.since}T00:00:00Z`), { dateStyle: "short", timeZone: "UTC" }) })}</span>
      </div>
      <button type="button" className={`${ghostBtn} mt-3 self-start !py-1.5 text-xs`} aria-expanded={open} onClick={() => setOpen(!open)}>{t(open ? "skillSettings.close" : "skillSettings.manage")}</button>
      {open && <SkillManage skill={s} onChange={onChange} />}
    </Card>
  );
}
