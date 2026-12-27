"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { LocaleSwitcher } from "@/components/auth/LocaleSwitcher";
import { card } from "@/components/desk/ui";
import { AxionLogo } from "@/components/shell/AxionLogo";
import { Skeleton } from "@/components/ui/primitives";
import { publicApi } from "@/lib/desk/api";
import { SurveyForm } from "./SurveyForm";

interface Info { kind: "csat" | "nps"; organization: string; ticket: { number: number; subject: string } | null; state: "open" | "answered" | "expired" }

/** Pesquisa sem login. O segredo vem no fragmento (#): não vai para o servidor da página nem para o histórico de acesso. */
export function PublicSurvey() {
  const t = useTranslations("surveys");
  const [token, setToken] = useState<string | null>(null);
  const [info, setInfo] = useState<Info | "invalid" | null>(null);

  useEffect(() => {
    let alive = true;
    const value = decodeURIComponent(location.hash.slice(1));
    const load = value ? publicApi.get<Info>(`public/surveys/${encodeURIComponent(value)}`) : Promise.reject(new Error("sem token"));
    load.then((i) => { if (alive) { setToken(value); setInfo(i); } }, () => alive && setInfo("invalid"));
    return () => { alive = false; };
  }, []);

  return (
    <div className="mx-auto flex min-h-dvh max-w-xl flex-col px-4 py-6">
      <header className="mb-6 flex items-center gap-4"><p className="min-w-0 flex-1 truncate font-semibold">{info && info !== "invalid" ? info.organization : ""}</p><LocaleSwitcher /></header>
      <main className="flex-1">
        {!info ? <Skeleton className="h-64 w-full rounded-ax-xl" /> : (
          <section className={`${card} p-6`}>
            {info === "invalid" ? <p className="text-sm">{t("public.invalid")}</p> : (
              <>
                <h1 className="mb-1 text-xl font-semibold tracking-tight">{t(info.kind === "csat" ? "public.csatTitle" : "public.npsTitle", { organization: info.organization })}</h1>
                {info.ticket && <p className="mb-4 text-sm text-ax-muted">#{info.ticket.number} {info.ticket.subject}</p>}
                <div className="mt-4">
                  {info.state !== "open" ? <p className="text-sm">{t(info.state === "answered" ? "form.alreadyAnswered" : "form.expired")}</p>
                    : <SurveyForm kind={info.kind} send={(a) => publicApi.post(`public/surveys/${encodeURIComponent(token!)}`, a)} />}
                </div>
              </>
            )}
          </section>
        )}
      </main>
      <footer className="mt-6 flex justify-end opacity-70"><AxionLogo size={18} /></footer>
    </div>
  );
}
