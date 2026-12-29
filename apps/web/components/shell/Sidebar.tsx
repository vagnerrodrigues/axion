"use client";

import {
  Activity, BookOpen, Zap, BrainCircuit, Bug, Building2, ChartColumn, ChartPie, CheckCheck, ClipboardList, GitBranch, Headset, History, House, LayoutGrid, ListChecks, LogOut, Package, Search, Server, Settings, ShieldCheck, Signature, Smile, Sparkles, Users, Webhook, Workflow, type LucideIcon,
} from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useTransition } from "react";
import { Link, usePathname, useRouter } from "@/i18n/navigation";
import { routing } from "@/i18n/routing";
import type { Me } from "@/lib/auth/adapter";
import { Avatar } from "@/components/ui/primitives";
import { AxionLogo } from "./AxionLogo";
import { NoticesButton, type NoticesState } from "./Notices";

type NavKey = "home" | "tickets" | "clients" | "contacts" | "business" | "satisfaction" | "sla" | "settings" | "platform"
  | "sign" | "dashboards" | "catalog" | "approvals" | "problems" | "changes" | "releases" | "observability" | "aiCenter" | "knowledge" | "processes" | "forms" | "flows" | "flowTasks" | "flowRuns" | "flowWebhooks";
export interface NavItem { href: string; key: NavKey; icon: LucideIcon }
export interface NavGroup { key: "start" | "manage" | "flow" | "itsm" | "ops" | "governance" | "system"; items: NavItem[] }

/**
 * Navegação por grupos. Business e Central da IA só para admin/gestor; Plataforma para operadores;
 * a conta master (sem organização) vê só Plataforma e Configurações.
 */
export function navFor(me: Me): NavGroup[] {
  if (!me.tenant) return [{ key: "system", items: [{ href: "/platform", key: "platform", icon: Server }, { href: "/settings", key: "settings", icon: Settings }] }];
  const managers = ["admin", "manager"].includes(me.role ?? "");
  return [
    { key: "start", items: [{ href: "/", key: "home", icon: House }, { href: "/dashboards", key: "dashboards", icon: ChartColumn }, ...(managers ? [{ href: "/ai", key: "aiCenter" as const, icon: BrainCircuit }] : [])] },
    {
      key: "manage", items: [
        { href: "/tickets", key: "tickets", icon: Headset },
        { href: "/clients", key: "clients", icon: Building2 },
        { href: "/contacts", key: "contacts", icon: Users },
        ...(managers ? [{ href: "/business", key: "business" as const, icon: ChartPie }] : []),
        { href: "/satisfaction", key: "satisfaction", icon: Smile },
        { href: "/documents", key: "sign", icon: Signature },
      ],
    },
    // Módulo à parte; some do menu quando a organização não o tem ligado.
    ...(me.tenant.modules?.flow === false ? [] : [{
      key: "flow" as const, items: [
        { href: "/processes", key: "processes" as const, icon: Workflow },
        { href: "/forms", key: "forms" as const, icon: ClipboardList },
        { href: "/flows/tasks", key: "flowTasks" as const, icon: ListChecks },
        { href: "/flows/runs", key: "flowRuns" as const, icon: History },
        { href: "/flows", key: "flows" as const, icon: Zap },
        ...(managers ? [{ href: "/flows/webhooks", key: "flowWebhooks" as const, icon: Webhook }] : []),
      ],
    }]),
    {
      key: "itsm", items: [
        { href: "/catalog", key: "catalog", icon: LayoutGrid },
        { href: "/approvals", key: "approvals", icon: CheckCheck },
        { href: "/knowledge", key: "knowledge", icon: BookOpen },
        { href: "/problems", key: "problems", icon: Bug },
        { href: "/changes", key: "changes", icon: GitBranch },
        { href: "/releases", key: "releases", icon: Package },
      ],
    },
    { key: "ops", items: [{ href: "/observability", key: "observability", icon: Activity }] },
    { key: "governance", items: [{ href: "/sla", key: "sla", icon: ShieldCheck }] },
    {
      key: "system", items: [
        { href: "/settings", key: "settings", icon: Settings },
        ...(me.platformAdmin ? [{ href: "/platform", key: "platform" as const, icon: Server }] : []),
      ],
    },
  ];
}

export const isActive = (pathname: string, href: string) => (href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`));

export function Sidebar({ me, onSignOut, onNavigate, onAssistant, assistantOpen, onSearch, notices }:
  { me: Me; notices?: NoticesState; onSignOut: () => void; onNavigate?: () => void; onAssistant?: () => void; assistantOpen?: boolean; onSearch?: () => void }) {
  const tas = useTranslations("assistant");
  const t = useTranslations("desk.nav");
  const ta = useTranslations("app");
  const ts = useTranslations("desk.search");
  const pathname = usePathname();
  const groups = navFor(me);
  // Vale o endereço mais específico: em /flows/runs acende "Acompanhamento", não "Automações".
  const current = groups.flatMap((g) => g.items.map((i) => i.href)).filter((h) => isActive(pathname, h)).sort((a, b) => b.length - a.length)[0];
  const role = me.role ? ta(`roles.${me.role}`) : t("master");

  return (
    <div className="flex h-full flex-col">
      <div className="px-6 pb-6 pt-7">
        <div className="flex items-center justify-between gap-2">
          <Link href={me.tenant ? "/" : "/platform"} onClick={onNavigate} className="inline-flex rounded-ax-sm" aria-label="AXION">
            <AxionLogo />
          </Link>
          {notices && <NoticesButton state={notices} side="left" readOnly={!!me.support} onNavigate={onNavigate} />}
        </div>
        {me.tenant && <p className="mt-2 truncate text-xs text-ax-subtle" title={me.tenant.name}>{me.tenant.name}</p>}
      </div>

      {onSearch && (
        <div className="px-3 pb-2">
          <button type="button" onClick={onSearch} aria-keyshortcuts="Control+K Meta+K"
            className="flex h-11 w-full items-center gap-2.5 rounded-ax border border-ax-border bg-ax-bg px-3 text-sm text-ax-muted transition-colors duration-150 ease-ax hover:border-ax-border-strong hover:text-ax-text">
            <Search aria-hidden className="size-[18px] flex-none" strokeWidth={1.9} /><span className="whitespace-nowrap">{ts("menu")}</span>
            <kbd className="ml-auto hidden whitespace-nowrap rounded border border-ax-border px-1 text-[10px] font-medium text-ax-muted md:inline">Ctrl K</kbd>
          </button>
        </div>
      )}
      {onAssistant && (
        <div className="px-3 pb-5">
          <button type="button" onClick={onAssistant} aria-expanded={assistantOpen} aria-keyshortcuts="Control+J Meta+J"
            className="flex h-11 w-full items-center gap-2.5 rounded-ax border border-ax-accent/40 bg-ax-accent/10 px-3 text-sm font-medium transition-colors duration-150 ease-ax hover:border-ax-accent/70 hover:bg-ax-accent/15">
            <Sparkles aria-hidden className="size-[18px] text-ax-accent" strokeWidth={1.9} /><span className="whitespace-nowrap">{me?.tenant?.assistantName ? tas("talkTo", { name: me.tenant.assistantName }) : tas("open")}</span>
            <kbd className="ml-auto hidden whitespace-nowrap rounded border border-ax-border px-1 text-[10px] font-medium text-ax-muted md:inline">Ctrl J</kbd>
          </button>
        </div>
      )}

      <nav aria-label={t("menu")} className="flex-1 space-y-5 overflow-y-auto px-3 pb-4">
        {groups.map((g) => (
          <div key={g.key}>
            <p className="mb-1.5 px-3 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ax-subtle">{t(`groups.${g.key}`)}</p>
            <ul className="space-y-0.5">
              {g.items.map(({ href, key, icon: Icon }) => {
                const active = href === current;
                return (
                  <li key={href}>
                    <Link href={href} onClick={onNavigate} aria-current={active ? "page" : undefined}
                      className={`group relative flex h-10 items-center gap-3 rounded-ax px-3 text-sm transition-colors duration-150 ease-ax ${
                        active ? "bg-ax-surface-2 font-medium text-ax-text" : "text-ax-muted hover:bg-ax-surface/70 hover:text-ax-text"}`}>
                      {active && <span aria-hidden className="absolute inset-y-2.5 left-0 w-[3px] rounded-full bg-ax-accent" />}
                      <Icon aria-hidden className={`size-[18px] transition-colors ${active ? "text-ax-accent" : "text-ax-subtle group-hover:text-ax-text"}`} strokeWidth={1.9} />
                      {t(key)}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      <div className="space-y-3 border-t border-ax-border p-4">
        <div className="flex items-center gap-3 px-1">
          <Avatar name={me.identity.name} size={36} tone={3} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium" title={me.identity.name}>{me.identity.name}</p>
            <p className="truncate text-xs capitalize text-ax-muted">{role}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <LocaleSegment />
          <button type="button" onClick={onSignOut} title={t("signOut")}
            className="ml-auto inline-flex h-8 items-center gap-2 rounded-ax-sm px-2.5 text-xs text-ax-muted transition-colors duration-150 hover:bg-ax-surface-2 hover:text-ax-text">
            <LogOut aria-hidden className="size-4" />{t("signOut")}
          </button>
        </div>
      </div>
    </div>
  );
}

const SHORT: Record<string, string> = { "pt-BR": "PT", en: "EN", es: "ES" };

/** Seletor de idioma compacto (troca só o segmento de idioma da rota). */
export function LocaleSegment() {
  const tc = useTranslations("common");
  const locale = useLocale();
  const router = useRouter();
  const pathname = usePathname();
  const [pending, start] = useTransition();
  return (
    <div role="group" aria-label={tc("language")} aria-busy={pending} className="flex rounded-ax-sm border border-ax-border p-0.5">
      {routing.locales.map((l) => (
        <button key={l} type="button" lang={l} title={tc(`languages.${l}`)} aria-pressed={l === locale}
          onClick={() => start(() => router.replace(pathname, { locale: l, scroll: false }))}
          className={`h-6 min-w-8 rounded-[6px] px-1.5 text-[11px] font-semibold transition-colors duration-150 ${
            l === locale ? "bg-ax-surface-3 text-ax-text" : "text-ax-subtle hover:text-ax-text"}`}>
          {SHORT[l] ?? l}
        </button>
      ))}
    </div>
  );
}
