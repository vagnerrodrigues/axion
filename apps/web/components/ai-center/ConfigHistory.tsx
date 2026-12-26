"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { ghostBtn } from "@/components/desk/ui";
import type { ConfigVersion } from "@/lib/ai-center/api";
import { api } from "@/lib/desk/api";

/** Versões de um ajuste (comportamento ou habilidade): rascunhos e publicações, com voltar atrás. */
export function ConfigHistory({ kind, id, onPublish }: { kind: "behavior" | "skill"; id: string; onPublish: (version: number) => void }) {
  const t = useTranslations("aiCenter.config");
  const format = useFormatter();
  const [items, setItems] = useState<ConfigVersion[] | null>(null);
  useEffect(() => { let alive = true; api.get<ConfigVersion[]>(`ai/center/config/${kind}/${id}/versions`).then((r) => alive && setItems(r), () => alive && setItems([])); return () => { alive = false; }; }, [kind, id]);
  if (!items) return null;
  if (!items.length) return <p className="mt-3 text-xs text-ax-muted">{t("noVersions")}</p>;
  const live = items.find((v) => v.published)?.version;
  return (
    <ul className="mt-3 divide-y divide-ax-border border-t border-ax-border text-sm">
      {items.map((v) => (
        <li key={v.version} className="flex flex-wrap items-center gap-2 py-2">
          <span className="font-medium">{t("version", { n: v.version })}</span>
          <span className={`text-[11px] font-medium ${v.version === live ? "text-ax-success" : v.published ? "text-ax-muted" : "text-ax-warning"}`}>{t(v.version === live ? "live" : v.published ? "past" : "draft")}</span>
          <span className="text-xs text-ax-muted">{[v.person, format.dateTime(new Date(v.createdAt), { dateStyle: "short", timeStyle: "short" })].filter(Boolean).join(" · ")}</span>
          {typeof v.data.instructions === "string" && v.data.instructions && <span className="min-w-0 basis-full truncate text-xs text-ax-muted">{v.data.instructions}</span>}
          {v.version !== live && <button type="button" className={ghostBtn} onClick={() => onPublish(v.version)}>{t(v.published ? "restore" : "publish")}</button>}
        </li>
      ))}
    </ul>
  );
}
