"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { Empty, ghostBtn } from "@/components/desk/ui";
import { Card, Skeleton } from "@/components/ui/primitives";
import { Link, useRouter } from "@/i18n/navigation";
import type { Gaps as Data } from "@/lib/ai-center/api";
import { api } from "@/lib/desk/api";
import { useLoad } from "./common";

/** Assuntos sem artigo e a evolução assistida: a IA rascunha a partir do chamado, uma pessoa revisa e publica. */
export function Gaps() {
  const t = useTranslations("aiCenter.gaps");
  const tc = useTranslations("aiCenter");
  const router = useRouter();
  const { data, failed } = useLoad<Data>("ai/center/gaps");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function draft(ticket: string) {
    setBusy(ticket); setError(null);
    try {
      const a = await api.post<{ id: string }>(`tickets/${ticket}/kb-draft`, {});
      router.push(`/knowledge/${a.id}`);
    } catch { setError(ticket); setBusy(null); }
  }

  return (
    <section aria-labelledby="gaps" className="mt-8">
      <h2 id="gaps" className="text-[15px] font-semibold">{t("title")}</h2>
      {failed ? <Empty>{tc("loadError")}</Empty> : !data ? <Skeleton className="mt-3 h-32 w-full rounded-ax-xl" /> : (
        <>
          <p className="mb-3 mt-1 max-w-3xl text-xs text-ax-muted">{t("method", { days: data.days, total: data.total, n: data.uncovered })}</p>
          {!data.groups.length ? <Empty>{t("none")}</Empty> : (
            <ul className="space-y-3">
              {data.groups.map((g) => (
                <li key={g.category ?? ""}>
                  <Card className="p-4">
                    <h3 className="text-sm font-semibold">{g.category ?? t("noCategory")} <span className="font-normal text-ax-muted">· {t("count", { n: g.count })}</span></h3>
                    <ul className="mt-2 divide-y divide-ax-border">
                      {g.tickets.map((x) => (
                        <li key={x.id} className="flex flex-wrap items-center gap-2 py-2">
                          <Link href={`/tickets/${x.id}`} className="min-w-0 flex-1 truncate text-sm text-ax-accent hover:underline">#{x.number} {x.subject}</Link>
                          {x.solved ? <button type="button" className={ghostBtn} disabled={!!busy} onClick={() => void draft(x.id)}>{t(busy === x.id ? "drafting" : "draft")}</button>
                            : <span className="text-xs text-ax-muted">{t("unsolved")}</span>}
                          {error === x.id && <p role="alert" className="w-full text-xs text-ax-danger">{t("error")}</p>}
                        </li>
                      ))}
                    </ul>
                  </Card>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
