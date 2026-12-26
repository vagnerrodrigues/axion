"use client";

import { BrainCircuit, FlaskConical } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState, type ReactNode } from "react";
import { useMe } from "@/components/desk/AppShell";
import { Empty, Page } from "@/components/desk/ui";
import { Link, usePathname } from "@/i18n/navigation";
import { api } from "@/lib/desk/api";
import { PERIODS, type Period } from "@/lib/ai-center/api";

const TABS = [{ href: "/ai", key: "overview" }, { href: "/ai/context", key: "context" }, { href: "/ai/training", key: "training" }, { href: "/ai/skills", key: "skills" }, { href: "/ai/activity", key: "activity" }, { href: "/ai/feedback", key: "feedback" }, { href: "/ai/guidance", key: "guidance" }] as const;

/** Moldura da Central da IA: só admin e gestor (a API também recusa os demais). */
export function Shell({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  const t = useTranslations("aiCenter");
  const me = useMe();
  const pathname = usePathname();
  const title = <span className="inline-flex items-center gap-2"><BrainCircuit aria-hidden className="size-6 text-ax-accent" />{t("title")}</span>;
  if (!["admin", "manager"].includes(me.role ?? "")) return <Page title={title}><Empty>{t("forbidden")}</Empty></Page>;
  return (
    <Page title={title} actions={actions}>
      <p className="-mt-3 mb-5 max-w-3xl text-sm text-ax-muted">{t("lead")}</p>
      <nav className="mb-6 flex gap-1 overflow-x-auto border-b border-ax-border text-sm" aria-label={t("tabs.label")}>
        {TABS.map((x) => {
          const active = pathname === x.href;
          return (
            <Link key={x.href} href={x.href} aria-current={active ? "page" : undefined}
              className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 ${active ? "border-ax-accent font-medium text-ax-text" : "border-transparent text-ax-muted hover:text-ax-text"}`}>
              {t(`tabs.${x.key}`)}
            </Link>
          );
        })}
      </nav>
      {children}
    </Page>
  );
}

export function PeriodPicker({ value, onChange }: { value: Period; onChange: (p: Period) => void }) {
  const t = useTranslations("aiCenter.period");
  return (
    <div role="group" aria-label={t("label")} className="flex rounded-ax-sm border border-ax-border p-0.5">
      {PERIODS.map((p) => (
        <button key={p} type="button" aria-pressed={p === value} onClick={() => onChange(p)}
          className={`h-7 whitespace-nowrap rounded-[6px] px-2.5 text-xs font-medium transition-colors duration-150 ${p === value ? "bg-ax-surface-3 text-ax-text" : "text-ax-muted hover:text-ax-text"}`}>
          {t("days", { n: p })}
        </button>
      ))}
    </div>
  );
}

export function DemoNote() {
  const t = useTranslations("aiCenter");
  return (
    <p role="note" className="mb-5 flex items-start gap-2.5 rounded-ax border border-ax-warning/40 bg-ax-warning/10 px-4 py-3 text-sm">
      <FlaskConical aria-hidden className="mt-0.5 size-4 shrink-0 text-ax-warning" />{t("demo")}
    </p>
  );
}

/** Busca um recurso e guarda a última resposta; troca de filtro mantém o que está na tela até a nova chegar. */
export function useLoad<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    api.get<T>(path).then((d) => { if (alive) { setData(d); setFailed(false); } }, () => alive && setFailed(true));
    return () => { alive = false; };
  }, [path]);
  return { data, failed };
}

/** Nos números, a taxa só existe quando houve alguma decisão ou execução. */
export function usePercent() {
  const format = useFormatter();
  return (part: number, total: number) => (total ? format.number(part / total, { style: "percent", maximumFractionDigits: 0 }) : "—");
}

const ERRORS = ["aborted", "api_400", "api_401", "api_403", "api_429", "api_500", "api_529"] as const;
/** Motivo da falha em linguagem de gente; código desconhecido aparece como veio. */
export function useErrorLabel() {
  const t = useTranslations("aiCenter.errors");
  return (e: string | null) => ((ERRORS as readonly string[]).includes(e ?? "") ? t(e as (typeof ERRORS)[number]) : e ? t("other", { code: e }) : t("unknown"));
}
