"use client";

import { useTranslations } from "next-intl";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { AxionLogo } from "@/components/shell/AxionLogo";
import { LocaleSwitcher } from "@/components/auth/LocaleSwitcher";
import { API_URL } from "@/lib/auth/adapter";
import type { PublicReport } from "@/lib/ops";
import { SefazGrid, SefazIncidents, SefazLegend, SefazSummary, UfCards } from "./SefazBoard";

const REFRESH_MS = 60_000;

/** Página de status pública: disponibilidade da NF-e nas UFs que a organização escolheu. */
export function PublicStatus() {
  const { slug } = useParams<{ slug: string }>();
  const t = useTranslations("ops.public");
  const [r, setR] = useState<PublicReport | null>(null);
  const [state, setState] = useState<"loading" | "missing" | "error" | "ok">("loading");

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch(`${API_URL}/v1/public/status/${encodeURIComponent(slug)}`, { credentials: "omit" });
        if (!alive) return;
        if (res.status === 404) { setState("missing"); return; }
        if (!res.ok) throw new Error(String(res.status));
        setR(await res.json()); setState("ok");
      } catch { if (alive) setState((s) => (s === "ok" ? s : "error")); }
    };
    void load();
    const id = setInterval(load, REFRESH_MS);
    return () => { alive = false; clearInterval(id); };
  }, [slug]);

  return (
    <div className="min-h-dvh">
      <header className="border-b border-ax-border">
        <div className="mx-auto flex max-w-6xl items-center gap-4 px-4 py-4 md:px-8">
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-xl font-semibold tracking-tight">{r?.title ?? t("heading")}</h1>
            {r && <p className="text-xs text-ax-muted">{t("by", { org: r.organization })}{r.ufs.length ? ` · ${t("ufs", { ufs: r.ufs.join(", ") })}` : ""}</p>}
          </div>
          <LocaleSwitcher />
        </div>
      </header>
      <main className="mx-auto max-w-6xl space-y-5 px-4 py-6 md:px-8">
        {state === "missing" ? <p className="py-16 text-center text-ax-muted">{t("missing")}</p>
          : !r ? <p className="py-16 text-center text-ax-muted">{state === "error" ? t("error") : t("loading")}</p> : (
            <>
              <p className="text-sm text-ax-muted">{t("lead")}</p>
              <SefazSummary r={r} />
              <UfCards r={r} ufs={r.ufs} />
              <SefazGrid r={r} />
              <SefazLegend />
              <SefazIncidents r={r} />
            </>
          )}
        <footer className="flex items-center justify-between gap-3 border-t border-ax-border pt-5 text-xs text-ax-subtle">
          <span>{t("footer")}</span>
          <span className="inline-flex items-center gap-2 opacity-70">{t("poweredBy")} <AxionLogo size={18} /></span>
        </footer>
      </main>
    </div>
  );
}
