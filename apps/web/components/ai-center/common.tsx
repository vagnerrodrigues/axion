"use client";

import { BookOpen, BrainCircuit, Clock3, FlaskConical, Gauge, GraduationCap, History, Lightbulb, MessageCircleHeart, Network, ShieldCheck, ThumbsUp, Wrench } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useMe } from "@/components/desk/AppShell";
import { Empty, Page } from "@/components/desk/ui";
import { Link, usePathname } from "@/i18n/navigation";
import { api } from "@/lib/desk/api";
import { PERIODS, type Period } from "@/lib/ai-center/api";

/** As 11 áreas da Central, agrupadas pelo que a pessoa vai fazer. */
const NAV = [
  { group: null, items: [{ href: "/ai", key: "overview", icon: Gauge }] },
  { group: "teach", items: [{ href: "/ai/training", key: "training", icon: GraduationCap }, { href: "/ai/knowledge", key: "knowledge", icon: BookOpen }, { href: "/ai/insights", key: "insights", icon: Lightbulb }] },
  { group: "configure", items: [{ href: "/ai/skills", key: "skills", icon: Wrench }, { href: "/ai/personality", key: "personality", icon: MessageCircleHeart }, { href: "/ai/integrations", key: "integrations", icon: Network }] },
  { group: "validate", items: [{ href: "/ai/lab", key: "lab", icon: FlaskConical }, { href: "/ai/activity", key: "activity", icon: History }, { href: "/ai/feedback", key: "feedback", icon: ThumbsUp }] },
  { group: "control", items: [{ href: "/ai/governance", key: "governance", icon: ShieldCheck }] },
] as const;

/** Moldura da Central da IA: só admin e gestor (a API também recusa os demais). */
export function Shell({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  const t = useTranslations("aiCenter");
  const me = useMe();
  const pathname = usePathname();
  const title = <span className="inline-flex items-center gap-2"><BrainCircuit aria-hidden className="size-6 text-ax-accent" />{t("title")}</span>;
  if (!["admin", "manager"].includes(me.role ?? "")) return <Page title={title}><Empty>{t("forbidden")}</Empty></Page>;
  return (
    <Page title={title}>
      <p className="-mt-3 mb-5 max-w-3xl text-sm text-ax-muted">{t("lead")}</p>
      <div className="lg:grid lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-8">
        <nav className="mb-6 flex gap-1 overflow-x-auto border-b border-ax-border pb-2 text-sm lg:mb-0 lg:flex-col lg:gap-0.5 lg:self-start lg:overflow-visible lg:border-0 lg:pb-0" aria-label={t("tabs.label")}>
          {NAV.map((g) => (
            <div key={g.group ?? "top"} className="contents lg:block">
              {g.group && <p className="hidden px-3 pb-1 pt-4 text-[11px] font-medium uppercase tracking-wider text-ax-subtle lg:block">{t(`tabs.groups.${g.group}`)}</p>}
              {g.items.map((x) => {
                const active = pathname === x.href || (x.key === "training" && (pathname === "/ai/context" || pathname.startsWith("/ai/training/")));
                return (
                  <Link key={x.href} href={x.href} aria-current={active ? "page" : undefined}
                    className={`flex h-9 flex-none items-center gap-2.5 whitespace-nowrap rounded-ax px-3 transition-colors duration-150 ${active ? "bg-ax-surface-2 font-medium text-ax-text" : "text-ax-muted hover:bg-ax-surface hover:text-ax-text"}`}>
                    <x.icon aria-hidden className={`size-4 ${active ? "text-ax-accent" : "text-ax-subtle"}`} />
                    {t(`tabs.${x.key}`)}
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>
        <div className="min-w-0">
          {actions && <div className="mb-4 flex flex-wrap justify-end gap-2">{actions}</div>}
          {children}
        </div>
      </div>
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
  const [turn, setTurn] = useState(0);
  const reload = useCallback(() => setTurn((n) => n + 1), []);
  useEffect(() => {
    let alive = true;
    api.get<T>(path).then((d) => { if (alive) { setData(d); setFailed(false); } }, () => alive && setFailed(true));
    return () => { alive = false; };
  }, [path, turn]);
  return { data, failed, reload };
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

/** Capacidade que ainda não existe: aparece como texto, nunca como botão. */
export function Soon({ items }: { items: { title: string; body: string }[] }) {
  const t = useTranslations("aiCenter");
  return (
    <section aria-label={t("soon")} className="mt-6">
      <h2 className="mb-3 inline-flex items-center gap-2 text-[15px] font-semibold tracking-tight"><Clock3 aria-hidden className="size-4 text-ax-muted" />{t("soon")}</h2>
      <ul className="grid gap-3 sm:grid-cols-2">
        {items.map((i) => (
          <li key={i.title} className="rounded-ax-lg border border-dashed border-ax-border p-4">
            <p className="text-sm font-medium">{i.title}</p>
            <p className="mt-1 text-xs leading-relaxed text-ax-muted">{i.body}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

const TEACHING = [{ href: "/ai/training", key: "talk" }, { href: "/ai/training/rules", key: "rules" }, { href: "/ai/training/examples", key: "examples" }, { href: "/ai/context", key: "context" }] as const;

/** Treinamento: ensinar conversando, as regras guardadas e o Contexto da organização. */
export function TrainingTabs() {
  const t = useTranslations("aiCenter.trainingTabs");
  const pathname = usePathname();
  return (
    <nav aria-label={t("label")} className="mb-4 flex w-fit max-w-full gap-1 overflow-x-auto rounded-ax-sm border border-ax-border p-0.5 text-sm">
      {TEACHING.map((x) => (
        <Link key={x.href} href={x.href} aria-current={pathname === x.href ? "page" : undefined}
          className={`whitespace-nowrap rounded-[6px] px-3 py-1.5 ${pathname === x.href ? "bg-ax-surface-3 font-medium" : "text-ax-muted hover:text-ax-text"}`}>{t(x.key)}</Link>
      ))}
    </nav>
  );
}
