"use client";

import { useFormatter, useTranslations } from "next-intl";
import { Empty } from "@/components/desk/ui";
import { Card, Skeleton } from "@/components/ui/primitives";
import { Link } from "@/i18n/navigation";
import type { Connection, Integrations as Data } from "@/lib/ai-center/api";
import { Shell, Soon, useLoad } from "./common";
import { NeuralCore } from "./NeuralCore";

const DOT = { up: "bg-ax-success", configured: "bg-ax-info", down: "bg-ax-danger", off: "bg-ax-surface-3" } as const;
/** Onde cada conexão é configurada dentro do AXION. As demais são variáveis do servidor. */
const CONFIG: Partial<Record<Connection["key"], string>> = { api: "/settings", webhooks: "/settings", sefaz: "/observability", embeddings: "/ai/knowledge" };

export function Integrations() {
  const t = useTranslations("aiCenter.integrations");
  const tc = useTranslations("aiCenter");
  const format = useFormatter();
  const { data, failed } = useLoad<Data>("ai/center/integrations");
  const when = (v: string) => format.dateTime(new Date(v), { dateStyle: "short", timeStyle: "short" });
  return (
    <Shell>
      {failed ? <Empty>{tc("loadError")}</Empty> : !data ? <Skeleton className="h-64 w-full rounded-ax-xl" /> : (
        <>
          <div className="mb-5 flex items-center gap-4">
            <NeuralCore active={data.items.some((i) => i.key === "model" && i.status === "up")} />
            <p className="text-sm text-ax-muted">{t("lead", { up: data.items.filter((i) => i.status === "up" || i.status === "configured").length, total: data.items.length })}<br />
              <span className="text-xs">{t("checked", { when: when(data.checkedAt) })}</span></p>
          </div>
          <ul className="grid gap-3 md:grid-cols-2">
            {data.items.map((c) => (
              <li key={c.key}>
                <Card className="h-full p-4">
                  <div className="flex items-center gap-2">
                    <span aria-hidden className={`size-2.5 flex-none rounded-full ${DOT[c.status]}`} />
                    <h2 className="min-w-0 flex-1 text-sm font-semibold">{t(`names.${c.key}.name`)}</h2>
                    <span className={`text-xs ${c.status === "down" ? "text-ax-danger" : "text-ax-muted"}`}>{t(`status.${c.status}`)}</span>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-ax-muted">{t(`names.${c.key}.desc`)}</p>
                  <p className="mt-2 flex flex-wrap gap-x-3 text-xs text-ax-muted">
                    <span>{t(c.external ? "external" : "internal")}</span>
                    {c.detail && <span className="truncate">{c.detail}</span>}
                    {c.lastAt && <span>{t("last", { when: when(c.lastAt) })}</span>}
                    {c.errors > 0 && <span className="text-ax-warning">{t("errors", { n: c.errors })}</span>}
                    {CONFIG[c.key] && <Link href={CONFIG[c.key]!} className="text-ax-accent hover:underline">{t("open")}</Link>}
                  </p>
                </Card>
              </li>
            ))}
          </ul>
        </>
      )}
      <Soon items={(["map", "permissions"] as const).map((k) => ({ title: t(`soon.${k}.title`), body: t(`soon.${k}.body`) }))} />
    </Shell>
  );
}
