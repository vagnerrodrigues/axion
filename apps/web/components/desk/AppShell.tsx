"use client";

import { useTranslations } from "next-intl";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { AxionMark } from "@/components/auth/AxionMark";
import { LocaleSwitcher } from "@/components/auth/LocaleSwitcher";
import { Link, usePathname, useRouter } from "@/i18n/navigation";
import { AuthError, authAdapter, type Me } from "@/lib/auth/adapter";

const MeContext = createContext<Me | null>(null);
export const useMe = () => useContext(MeContext)!;

const NAV = [
  { href: "/", key: "home" },
  { href: "/tickets", key: "tickets" },
  { href: "/clients", key: "clients" },
  { href: "/sla", key: "sla" },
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

  // Conta master (sem organização) só usa o Console.
  const master = !me.tenant;
  if (master && !MASTER_PATHS.some((x) => pathname.startsWith(x))) return null; // o efeito acima leva ao Console
  const platformLink = { href: "/platform", key: "platform" } as const;
  const nav = master ? [platformLink, { href: "/settings", key: "settings" } as const] : me.platformAdmin ? [...NAV, platformLink] : NAV;
  return (
    <MeContext.Provider value={me}>
      <div className="flex min-h-screen">
        <aside className="hidden w-56 shrink-0 flex-col gap-1 border-r border-ax-border bg-ax-surface p-4 md:flex">
          <div className="mb-6 flex items-center gap-2 font-semibold"><AxionMark size={26} />AXION</div>
          {nav.map((n) => {
            const active = n.href === "/" ? pathname === "/" : pathname.startsWith(n.href);
            return (
              <Link key={n.href} href={n.href} aria-current={active ? "page" : undefined}
                className={`rounded-ax-sm px-3 py-2 text-sm ${active ? "bg-ax-surface-2 font-medium text-ax-text" : "text-ax-muted hover:bg-ax-surface-2 hover:text-ax-text"}`}>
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
          {children}
        </div>
      </div>
    </MeContext.Provider>
  );
}
