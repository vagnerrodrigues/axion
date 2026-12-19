"use client";

import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { API_INIT, API_URL } from "@/lib/auth/adapter";

interface Item { id: string; kind: "info" | "warning" | "maintenance"; message: Record<string, string>; startsAt: string; endsAt: string | null; upcoming?: boolean }
const KEY = "axion.dismissedAnnouncements";

/** Avisos da plataforma (operador → todas as organizações). Avisos informativos podem ser dispensados na sessão. */
export function AnnouncementBar() {
  const t = useTranslations("common.announcement");
  const locale = useLocale();
  const format = useFormatter();
  const [items, setItems] = useState<Item[]>([]);
  // Só some no navegador; no servidor a lista de avisos ainda está vazia, então não há diferença de hidratação.
  const [hidden, setHidden] = useState<string[]>(() => {
    try { return typeof window === "undefined" ? [] : JSON.parse(sessionStorage.getItem(KEY) ?? "[]"); } catch { return []; }
  });

  useEffect(() => {
    let alive = true;
    fetch(`${API_URL}/v1/announcements`, API_INIT).then((r) => (r.ok ? r.json() : []), () => []).then((x: Item[]) => {
      // "programada" x "em andamento" é decidido ao buscar (fora do render: as telas de login são estáticas)
      const now = Date.now();
      if (alive) setItems(Array.isArray(x) ? x.map((a) => ({ ...a, upcoming: new Date(a.startsAt).getTime() > now })) : []);
    });
    return () => { alive = false; };
  }, []);

  const visible = items.filter((a) => !hidden.includes(a.id));
  if (!visible.length) return null;
  const dismiss = (id: string) => {
    const next = [...hidden, id];
    setHidden(next);
    try { sessionStorage.setItem(KEY, JSON.stringify(next)); } catch { /* ignore */ }
  };
  const when = (s: string) => format.dateTime(new Date(s), { dateStyle: "short", timeStyle: "short" });

  return (
    <div className="relative z-20">
      {visible.map((a) => {
        const upcoming = !!a.upcoming;
        const tone = a.kind === "info" ? "border-ax-accent/40 bg-ax-accent/10" : a.kind === "warning" ? "border-ax-warning/40 bg-ax-warning/10" : "border-ax-danger/40 bg-ax-danger/10";
        return (
          <div key={a.id} role={a.kind === "info" ? "status" : "alert"} className={`flex items-start justify-between gap-3 border-b px-6 py-2 text-sm text-ax-text ${tone}`}>
            <p>
              <b className="mr-2">{t(a.kind === "maintenance" ? (upcoming ? "scheduled" : "maintenance") : a.kind)}</b>
              {a.message[locale] || a.message["pt-BR"]}
              {a.kind === "maintenance" && <span className="ml-2 text-ax-muted">{a.endsAt ? t("window", { from: when(a.startsAt), to: when(a.endsAt) }) : t("from", { from: when(a.startsAt) })}</span>}
            </p>
            {a.kind === "info" && <button type="button" className="text-ax-muted hover:text-ax-text" aria-label={t("dismiss")} onClick={() => dismiss(a.id)}>×</button>}
          </div>
        );
      })}
    </div>
  );
}
