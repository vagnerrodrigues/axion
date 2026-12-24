"use client";

import { Workflow } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Empty, Page } from "@/components/desk/ui";
import { Pill } from "@/components/itsm/common";
import { Skeleton } from "@/components/ui/primitives";
import { usePathname } from "@/i18n/navigation";
import { api } from "@/lib/desk/api";
import { errorCode, isTrigger, splitError, took, type FlowIssue, type FlowStatus, type RunStatus } from "@/lib/flow";

const SCREENS = { "/forms": "forms", "/processes": "processes", "/flows/runs": "runs", "/flows/tasks": "tasks", "/flows/webhooks": "webhooks" } as const;

/** Moldura das telas do Flow; a navegação do módulo fica no menu lateral. Desenhar e publicar é da gestão (a API também recusa). */
export function Shell({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  const t = useTranslations("flow");
  const screen = SCREENS[usePathname() as keyof typeof SCREENS] ?? "flows";
  return (
    <Page title={<span className="inline-flex items-center gap-2"><Workflow aria-hidden className="size-6 text-ax-accent" />{t(`screens.${screen}.title`)}</span>} actions={actions}>
      <p className="-mt-3 mb-6 max-w-3xl text-sm text-ax-muted">{t(`screens.${screen}.lead`)}</p>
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
  return (e: unknown) => {
    const c = errorCode(e);
    const other = c === "duplicate_record" ? ((e as { body?: { record?: { number: number; title: string } } }).body?.record) : undefined;
    if (other) return t("duplicate_record_of", { n: other.number, title: other.title });
    return t.has(c as "generic") ? t(c as "generic") : t("generic");
  };
}

export function useTook() {
  const format = useFormatter();
  return (from: string, to: string) => {
    const { unit, value } = took(from, to);
    return format.number(value, { style: "unit", unit, unitDisplay: "short" });
  };
}

/** Duração em segundos, na maior unidade que faz sentido. */
export function useDuration() {
  const took = useTook();
  return (seconds: number) => took(new Date(0).toISOString(), new Date(seconds * 1000).toISOString());
}

export function IssueText({ i }: { i: FlowIssue }) {
  const t = useTranslations("flow.issues");
  return <>{t.has(i.code as "other") ? t(i.code as "other", { detail: i.detail ?? "" }) : t("other", { detail: i.detail ?? i.code })}</>;
}
