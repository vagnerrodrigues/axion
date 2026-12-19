"use client";

import { useFormatter, useLocale, useNow, useTranslations } from "next-intl";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { AxionMark } from "@/components/auth/AxionMark";
import { LocaleSwitcher } from "@/components/auth/LocaleSwitcher";
import { Link, usePathname, useRouter } from "@/i18n/navigation";
import { AuthError, authAdapter, type Me } from "@/lib/auth/adapter";
import { AnnouncementBar } from "./AnnouncementBar";

const MeContext = createContext<Me | null>(null);
export const useMe = () => useContext(MeContext)!;

const NAV = [
  { href: "/", key: "home" },
  { href: "/tickets", key: "tickets" },
  { href: "/clients", key: "clients" },
  // Empresas > Pessoas: as pessoas aparecem como subitem da empresa
  { href: "/contacts", key: "contacts", sub: true },
  { href: "/sla", key: "sla" },
  { href: "/business", key: "business", managers: true },
  { href: "/settings", key: "settings" },
] as const;

/** Telas que a conta master (sem organização) usa: Console e o próprio perfil (senha, MFA). */
const MASTER_PATHS = ["/platform", "/settings"];

/** Moldura das telas logadas: confere a sessão, mostra navegação e organização. */
export function AppShell({ children }: { children: ReactNode }) {
  const t = useTranslations("desk.nav");
  const router = useRouter();
  const pathname = usePathname();
  const ta = useTranslations("app");
  const [me, setMe] = useState<Me | null>(null);
  const nowMs = useNow({ updateInterval: 60_000 }).getTime();
  const format = useFormatter();
  const locale = useLocale();
  const [failed, setFailed] = useState<false | "error" | "busy">(false);

  useEffect(() => {
    let alive = true;
    authAdapter.me().then((m) => {
      if (!alive) return;
      if (!m?.tenant && !m?.platformAdmin) router.replace("/login");
      else setMe(m);
    }, (e) => alive && setFailed(e instanceof AuthError && e.code === "rate_limited" ? "busy" : "error"));
    return () => { alive = false; };
  }, [router]);

  useEffect(() => {
    if (me && !me.tenant && !MASTER_PATHS.some((x) => pathname.startsWith(x))) router.replace("/platform");
  }, [me, pathname, router]);

  if (failed && !me)
    return (
      <main className="grid min-h-screen place-items-center content-center gap-4">
        <p>{ta(failed === "busy" ? "busyError" : "loadError")}</p>
        <button className="rounded-ax bg-ax-accent px-4 py-2 font-semibold text-ax-accent-contrast" type="button" onClick={() => location.reload()}>{ta("retry")}</button>
      </main>
    );
  if (!me) return <main className="grid min-h-screen place-items-center" aria-busy="true"><span className="size-6 animate-spin rounded-full border-2 border-ax-border border-t-ax-accent" /></main>;

  // Teste gratuito vencido: a API já recusa; aqui a pessoa entende o porquê.
  const trialEnd = me.tenant?.plan === "trial" && me.tenant.trialEndsAt ? new Date(me.tenant.trialEndsAt).getTime() : null;
  if (trialEnd != null && trialEnd < nowMs && !me.platformAdmin)
    return (
      <main className="grid min-h-screen place-items-center content-center gap-4 p-6 text-center">
        <AxionMark size={36} />
        <h1 className="text-lg font-semibold">{ta("trialExpired.title")}</h1>
        <p className="max-w-md text-sm text-ax-muted">{ta("trialExpired.body", { org: me.tenant!.name })}</p>
        <button type="button" className="rounded-ax border border-ax-border px-4 py-2 text-sm"
          onClick={async () => { await authAdapter.signOut(); router.replace("/login"); }}>{ta("signOut")}</button>
      </main>
    );
  const trialDays = trialEnd != null ? Math.ceil((trialEnd - nowMs) / 86_400_000) : null;

  // Conta master (sem organização) só usa o Console.
  const master = !me.tenant;
  if (master && !MASTER_PATHS.some((x) => pathname.startsWith(x))) return null; // o efeito acima leva ao Console
  const platformLink = { href: "/platform", key: "platform" } as const;
  // Business (dinheiro e custos) só para admin e gestor
  const tenantNav = NAV.filter((n) => !("managers" in n) || ["admin", "manager"].includes(me.role ?? ""));
  const nav = master ? [platformLink, { href: "/settings", key: "settings" } as const] : me.platformAdmin ? [...tenantNav, platformLink] : tenantNav;
  return (
    <MeContext.Provider value={me}>
      <div className="flex min-h-screen">
        <aside className="hidden w-56 shrink-0 flex-col gap-1 border-r border-ax-border bg-ax-surface p-4 md:flex">
          <div className="mb-6 flex items-center gap-2 font-semibold"><AxionMark size={26} />AXION</div>
          {nav.map((n) => {
            const active = n.href === "/" ? pathname === "/" : pathname.startsWith(n.href);
            return (
              <Link key={n.href} href={n.href} aria-current={active ? "page" : undefined}
                className={`rounded-ax-sm py-2 text-sm ${"sub" in n && n.sub ? "ml-3 border-l border-ax-border pl-4" : "px-3"} ${active ? "bg-ax-surface-2 font-medium text-ax-text" : "text-ax-muted hover:bg-ax-surface-2 hover:text-ax-text"}`}>
                {t(n.key)}
              </Link>
            );
          })}
          <div className="mt-auto space-y-3 text-xs text-ax-muted">
            <div className="truncate" title={me.tenant?.name ?? t("master")}>{me.tenant?.name ?? t("master")}</div>
            <div className="truncate">{me.identity.name}</div>
            <LocaleSwitcher />
            <button type="button" className="text-ax-muted underline-offset-2 hover:text-ax-text hover:underline"
              onClick={async () => { await authAdapter.signOut(); router.replace("/login"); }}>{t("signOut")}</button>
          </div>
        </aside>
        <div className="min-w-0 flex-1">
          <nav className="flex gap-4 border-b border-ax-border px-4 py-3 text-sm md:hidden" aria-label={t("menu")}>
            {nav.map((n) => <Link key={n.href} href={n.href} className="text-ax-muted">{t(n.key)}</Link>)}
          </nav>
          {me.support && (
            <div role="status" className="flex flex-wrap items-center justify-between gap-3 border-b border-ax-accent/50 bg-ax-accent/15 px-6 py-2 text-sm">
              <span>{ta("supportMode.banner", { org: me.tenant?.name ?? "", time: format.dateTime(new Date(me.support.expiresAt), { timeStyle: "short" }) })}</span>
              <button type="button" className="rounded-ax border border-ax-border px-3 py-1 text-xs hover:bg-ax-surface-2"
                // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- recarga completa: a sessão muda
                onClick={async () => { await authAdapter.signOut(); location.assign(`/${locale}/platform`); }}>{ta("supportMode.exit")}</button>
            </div>
          )}
          <AnnouncementBar />
          {trialDays != null && trialDays >= 0 && trialDays <= 7 && (
            <div role="status" className="border-b border-ax-warning/40 bg-ax-warning/10 px-6 py-2 text-sm">{ta("trialBanner", { n: trialDays })}</div>
          )}
          {children}
        </div>
      </div>
    </MeContext.Provider>
  );
}
