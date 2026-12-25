"use client";

import { ArrowLeft, BookOpen, ChevronRight, Search, SearchX } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { card, input } from "@/components/desk/ui";
import { RichText } from "@/components/desk/ticket/parts";
import { EmptyState, Skeleton } from "@/components/ui/primitives";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/desk/api";

interface Article { id: string; title: string; excerpt: string; category: string | null; updatedAt: string }

/** Artigos que a equipe publicou para o cliente: ler antes de abrir um chamado. */
export function PortalKnowledge() {
  const t = useTranslations("portal.knowledge");
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<Article[] | null>(null);
  const [failed, setFailed] = useState(false);
  const term = q.trim();
  useEffect(() => {
    let a = true;
    const id = setTimeout(() => {
      api.get<Article[]>(`portal/knowledge${term ? `?q=${encodeURIComponent(term)}` : ""}`).then((r) => { if (a) { setRows(r); setFailed(false); } }, () => a && setFailed(true));
    }, term ? 250 : 0);
    return () => { a = false; clearTimeout(id); };
  }, [term]);
  return (
    <>
      <h1 className="text-2xl font-bold tracking-tight">{t("title")}</h1>
      <p className="mb-5 text-sm text-ax-muted">{t("lead")}</p>
      <div role="search" className="relative mb-4">
        <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ax-muted" />
        <input type="search" maxLength={200} value={q} onChange={(e) => setQ(e.target.value)} aria-label={t("search")} placeholder={t("search")} className={`${input} h-11 pl-9 text-base md:text-sm`} />
      </div>
      {failed ? <p role="alert" className="py-10 text-center text-sm text-ax-muted">{t("error")}</p>
        : !rows ? <div aria-busy="true"><Skeleton className="h-40 w-full rounded-ax-xl" /></div>
        : rows.length === 0 ? <div className={`${card} px-4 pb-8`}>{term ? <EmptyState icon={SearchX} title={t("none")} /> : <EmptyState icon={BookOpen} title={t("empty")} body={t("emptyBody")} />}</div>
        : (
          <ul className="grid grid-cols-1 gap-2">
            {rows.map((a) => (
              <li key={a.id}>
                <Link href={`/portal/knowledge/${a.id}`} className={`${card} group flex items-center gap-4 p-4 transition-colors hover:border-ax-border-strong hover:bg-ax-surface-2`}>
                  <span aria-hidden className="grid size-11 flex-none place-items-center rounded-ax-lg border border-ax-info/25 bg-ax-info/10 text-ax-info"><BookOpen className="size-5" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{a.title}</span>
                    <span className="block truncate text-[13px] text-ax-muted">{a.category && <>{a.category} · </>}{a.excerpt}</span>
                  </span>
                  <ChevronRight aria-hidden className="size-5 flex-none text-ax-info transition-transform group-hover:translate-x-0.5" />
                </Link>
              </li>
            ))}
          </ul>
        )}
    </>
  );
}

export function PortalArticle({ id }: { id: string }) {
  const t = useTranslations("portal.knowledge");
  const format = useFormatter();
  const [a, setA] = useState<{ title: string; body: string; updatedAt: string } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    api.get<{ title: string; body: string; updatedAt: string }>(`portal/knowledge/${id}`).then((r) => alive && setA(r), () => alive && setFailed(true));
    return () => { alive = false; };
  }, [id]);
  return (
    <>
      <Link href="/portal/knowledge" className="mb-4 inline-flex items-center gap-1.5 text-sm text-ax-muted hover:text-ax-text"><ArrowLeft aria-hidden className="size-4" />{t("back")}</Link>
      {failed ? <p role="alert" className="py-10 text-center text-sm text-ax-muted">{t("notFound")}</p>
        : !a ? <div aria-busy="true"><Skeleton className="h-60 w-full rounded-ax-xl" /></div>
        : (
          <article className={`${card} p-5 sm:p-7`}>
            <h1 className="text-xl font-bold tracking-tight">{a.title}</h1>
            <p className="mb-5 mt-1 text-xs text-ax-muted">{t("updated", { date: format.dateTime(new Date(a.updatedAt), { dateStyle: "long" }) })}</p>
            <RichText text={a.body} className="text-sm" />
          </article>
        )}
    </>
  );
}
