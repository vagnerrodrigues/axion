"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { card } from "@/components/desk/ui";
import { api } from "@/lib/desk/api";
import { SurveyForm } from "./SurveyForm";

interface Item { id: string; kind: "csat" | "nps"; ticketId: string | null; ticketNumber: number | null; ticketSubject: string | null; score: number | null; answeredAt: string | null }

/** No chamado mostra a avaliação dele; na página inicial, o que ainda falta responder. */
export function PortalSurveys({ ticketId, status }: { ticketId?: string; status?: string }) {
  const t = useTranslations("surveys");
  const [items, setItems] = useState<Item[]>([]);
  // Recarrega quando o status muda: é o fechamento que cria a pesquisa.
  useEffect(() => {
    let alive = true;
    api.get<{ items: Item[] }>(`portal/surveys${ticketId ? `?ticketId=${ticketId}` : ""}`).then((r) => alive && setItems(r.items), () => {});
    return () => { alive = false; };
  }, [ticketId, status]);

  if (!items.length) return null;
  return (
    <div className="mb-4 grid gap-3">
      {(ticketId ? items.slice(0, 1) : items.slice(0, 2)).map((s) => (
        <section key={s.id} aria-label={t("portal.title")} className={`${card} border-l-4 border-l-ax-accent p-4`}>
          {!ticketId && s.ticketNumber !== null && <p className="mb-2 text-xs text-ax-muted">#{s.ticketNumber} {s.ticketSubject}</p>}
          {s.answeredAt ? <p className="text-sm">{t("portal.answered", { score: s.score ?? 0 })}</p>
            : <SurveyForm kind={s.kind} send={(a) => api.post(`portal/surveys/${s.id}`, a)} />}
        </section>
      ))}
    </div>
  );
}
