"use client";

import { Star } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { card } from "@/components/desk/ui";
import { api } from "@/lib/desk/api";
import type { SurveyItem } from "./Satisfaction";

/** Avaliação do cliente no chamado. Some enquanto não há pesquisa. */
export function TicketSurveyPanel({ ticketId, refreshKey }: { ticketId: string; refreshKey: number }) {
  const t = useTranslations("surveys.ticket");
  const [item, setItem] = useState<SurveyItem | null>(null);
  useEffect(() => {
    let alive = true;
    api.get<{ items: SurveyItem[] }>(`surveys?ticketId=${ticketId}`).then((r) => alive && setItem(r.items[0] ?? null), () => {});
    return () => { alive = false; };
  }, [ticketId, refreshKey]);
  if (!item) return null;
  return (
    <section className={`${card} p-4 text-sm`}>
      <h2 className="mb-2 flex items-center gap-2 font-semibold"><Star aria-hidden className="size-4 text-ax-warning" />{t("title")}</h2>
      {item.answeredAt ? <p className="font-medium">{t("score", { score: item.score ?? 0 })}</p> : <p className="text-ax-muted">{t("waiting")}</p>}
      {item.comment && <p className="mt-1 whitespace-pre-wrap text-ax-muted">{item.comment}</p>}
    </section>
  );
}
