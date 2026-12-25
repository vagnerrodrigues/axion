"use client";

import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { btn, Empty, ghostBtn } from "@/components/desk/ui";
import { Card, Skeleton } from "@/components/ui/primitives";
import type { Guidance as Item, GuidanceList } from "@/lib/ai-center/api";
import { api } from "@/lib/desk/api";
import { Shell, Soon } from "./common";
import { GuidanceForm } from "./GuidanceForm";

const EMPTY = { title: "", content: "", audience: "all", active: true } as const;

export function Training() {
  const t = useTranslations("aiCenter.guidance");
  const tc = useTranslations("aiCenter");
  const ts = useTranslations("aiCenter.training");
  const [data, setData] = useState<GuidanceList | null>(null);
  const [error, setError] = useState<"loadError" | "limit" | "saveError" | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const load = useCallback(() => api.get<GuidanceList>("ai/center/guidance").then((d) => setData(d), () => setError("loadError")), []);
  useEffect(() => { void load(); }, [load]);
  const done = () => { setEditing(null); setError(null); void load(); };

  async function change(action: () => Promise<unknown>) {
    setError(null);
    try { await action(); await load(); }
    catch (e) { setError((e as { code?: string }).code === "guidance_limit" ? "limit" : "saveError"); }
  }

  return (
    <Shell actions={<button type="button" className={btn} onClick={() => setEditing("new")}>{t("new")}</button>}>
      <p className="mb-4 max-w-3xl text-sm text-ax-muted">{t("lead")}</p>
      {error && <p role="alert" className="mb-3 text-sm text-ax-danger">{error === "loadError" ? tc("loadError") : t(error)}</p>}
      {editing === "new" && <Card className="mb-4 p-5"><GuidanceForm initial={EMPTY} onSaved={done} onCancel={() => setEditing(null)} /></Card>}
      {!data ? (error !== "loadError" && <Skeleton className="h-48 w-full rounded-ax-xl" />) : (
        <>
          <p className="mb-3 text-xs tabular-nums text-ax-muted">{t("used", { staff: data.used.staff, portal: data.used.portal, budget: data.budget })}</p>
          {!data.items.length ? <Empty>{t("empty")}</Empty> : (
            <ul className="space-y-3">
              {data.items.map((g: Item) => (
                <li key={g.id}>
                  <Card className="p-5">
                    {editing === g.id ? <GuidanceForm id={g.id} initial={{ title: g.title, content: g.content, audience: g.audience, active: g.active }} onSaved={done} onCancel={() => setEditing(null)} /> : (
                      <>
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className={`min-w-0 flex-1 text-[15px] font-semibold ${g.active ? "" : "text-ax-muted"}`}>{g.title}</h2>
                          <span className="rounded bg-ax-surface-3 px-1.5 py-0.5 text-[11px] text-ax-muted">{t(`audiences.${g.audience}`)}</span>
                          {!g.active && <span className="rounded bg-ax-warning/15 px-1.5 py-0.5 text-[11px] font-medium text-ax-warning">{t("off")}</span>}
                        </div>
                        <p className="mt-2 whitespace-pre-wrap break-words text-sm text-ax-muted">{g.content}</p>
                        <div className="mt-3 flex flex-wrap gap-2">
                          <button type="button" className={ghostBtn} onClick={() => setEditing(g.id)}>{t("edit")}</button>
                          <button type="button" className={ghostBtn} onClick={() => void change(() => api.patch(`ai/center/guidance/${g.id}`, { active: !g.active }))}>{t(g.active ? "disable" : "enable")}</button>
                          <button type="button" className={ghostBtn} onClick={() => { if (window.confirm(t("confirmDelete", { title: g.title }))) void change(() => api.del(`ai/center/guidance/${g.id}`)); }}>{t("delete")}</button>
                        </div>
                      </>
                    )}
                  </Card>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <Soon items={(["documents", "examples", "urls"] as const).map((k) => ({ title: ts(`${k}.title`), body: ts(`${k}.body`) }))} />
    </Shell>
  );
}
