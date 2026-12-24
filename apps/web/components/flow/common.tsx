"use client";

import { Workflow } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useMe } from "@/components/desk/AppShell";
import { Empty, Page } from "@/components/desk/ui";
import { Pill } from "@/components/itsm/common";
import { Skeleton } from "@/components/ui/primitives";
import { Link, usePathname } from "@/i18n/navigation";
import { api } from "@/lib/desk/api";
import { canManageFlows, errorCode, isTrigger, splitError, took, type FlowStatus, type RunStatus } from "@/lib/flow";

const TABS = [
  { href: "/flows", key: "flows" }, { href: "/flows/runs", key: "runs" }, { href: "/flows/tasks", key: "tasks" }, { href: "/flows/webhooks", key: "webhooks", managers: true },
] as const;

/** Moldura das telas do Flow. Toda a equipe acompanha; desenhar e publicar é da gestão (a API também recusa). */
export function Shell({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  const t = useTranslations("flow");
  const me = useMe();
  const pathname = usePathname();
  return (
    <Page title={<span className="inline-flex items-center gap-2"><Workflow aria-hidden className="size-6 text-ax-accent" />{t("title")}</span>} actions={actions}>
      <p className="-mt-3 mb-5 max-w-3xl text-sm text-ax-muted">{t("lead")}</p>
      <nav className="mb-6 flex gap-1 overflow-x-auto border-b border-ax-border text-sm" aria-label={t("title")}>
        {TABS.filter((x) => !("managers" in x) || canManageFlows(me.role)).map((x) => {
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

/** Busca com recarga manual e, se pedido, periódica enquanto a aba está visível. */
export function useResource<T>(path: string, everyMs?: number) {
  const [state, setState] = useState<{ path: string; data: T | null; error: string | null }>({ path, data: null, error: null });
  const reload = useCallback(() => api.get<T>(path).then((data) => setState({ path, data, error: null }),
    (e) => setState((s) => ({ path, data: s.path === path ? s.data : null, error: errorCode(e) }))), [path]);
  useEffect(() => {
    let alive = true;
    const go = () => api.get<T>(path).then((data) => alive && setState({ path, data, error: null }),
      (e) => alive && setState((s) => ({ path, data: s.path === path ? s.data : null, error: errorCode(e) })));
    void go();
    if (!everyMs) return () => { alive = false; };
    const tick = () => { if (document.visibilityState === "visible") void go(); };
    const timer = setInterval(tick, everyMs);
    document.addEventListener("visibilitychange", tick);
    return () => { alive = false; clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
  }, [path, everyMs]);
  const current = state.path === path;
  return { data: current ? state.data : null, error: current ? state.error : null, reload };
}

/** Carregando, módulo desligado, não encontrado ou erro. */
export function Pending({ error }: { error: string | null }) {
  const t = useTranslations("flow");
  if (!error) return <Skeleton className="h-64 w-full rounded-ax-xl" />;
  return <Empty>{t(error === "module_disabled" ? "moduleOff" : error.endsWith("not_found") ? "notFound" : "loadError")}</Empty>;
}

const FLOW_TONE = { draft: "neutral", active: "ok", paused: "warn", archived: "neutral" } as const;
export function FlowStatusPill({ s }: { s: FlowStatus }) {
  const t = useTranslations("flow.status");
  return <Pill k={FLOW_TONE[s]}>{t(s)}</Pill>;
}
const RUN_TONE = { running: "info", completed: "ok", failed: "bad", cancelled: "neutral" } as const;
export function RunStatusPill({ s }: { s: RunStatus }) {
  const t = useTranslations("flow.runStatus");
  return <Pill k={RUN_TONE[s]}>{t(s)}</Pill>;
}

export function useTriggerLabel() {
  const t = useTranslations("flow.triggers");
  return (s: string | null) => (isTrigger(s) ? t(s.replace(".", "_") as "ticket_created") : t("none"));
}

/** Motivo da falha em linguagem de gente; código desconhecido aparece como veio. */
export function useFailure() {
  const t = useTranslations("flow.failures");
  return (code: string | null) => {
    const [key, detail] = splitError(code ?? "");
    return t.has(key as "http") ? t(key as "http", { detail }) : t("other", { detail: detail || "?" });
  };
}

/** Erro de uma ação da tela. */
export function useActionError() {
  const t = useTranslations("flow.errors");
  return (e: unknown) => { const c = errorCode(e); return t.has(c as "generic") ? t(c as "generic") : t("generic"); };
}

export function useTook() {
  const format = useFormatter();
  return (from: string, to: string) => {
    const { unit, value } = took(from, to);
    return format.number(value, { style: "unit", unit, unitDisplay: "short" });
  };
}
