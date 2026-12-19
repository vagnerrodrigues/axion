"use client";

import { useTranslations } from "next-intl";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { AxionMark } from "@/components/auth/AxionMark";
import { LocaleSwitcher } from "@/components/auth/LocaleSwitcher";
import { Link, usePathname, useRouter } from "@/i18n/navigation";
import { authAdapter, type Me } from "@/lib/auth/adapter";

const MeContext = createContext<Me | null>(null);
export const useMe = () => useContext(MeContext)!;

const NAV = [
  { href: "/", key: "home" },
  { href: "/tickets", key: "tickets" },
  { href: "/clients", key: "clients" },
  { href: "/sla", key: "sla" },
] as const;

/** Moldura das telas logadas: confere a sessão, mostra navegação e organização. */
export function AppShell({ children }: { children: ReactNode }) {
  const t = useTranslations("desk.nav");
  const router = useRouter();
  const pathname = usePathname();
  const [me, setMe] = useState<Me | null>(null);

  useEffect(() => {
    let alive = true;
    authAdapter.me().then((m) => {
      if (!alive) return;
      if (!m?.tenant) router.replace("/login");
      else setMe(m);
    }, () => router.replace("/login"));
    return () => { alive = false; };
  }, [router]);

  if (!me) return <main className="grid min-h-screen place-items-center" aria-busy="true"><span className="size-6 animate-spin rounded-full border-2 border-ax-border border-t-ax-accent" /></main>;

  return (
    <MeContext.Provider value={me}>
      <div className="flex min-h-screen">
        <aside className="hidden w-56 shrink-0 flex-col gap-1 border-r border-ax-border bg-ax-surface p-4 md:flex">
          <div className="mb-6 flex items-center gap-2 font-semibold"><AxionMark size={26} />AXION</div>
          {NAV.map((n) => {
            const active = n.href === "/" ? pathname === "/" : pathname.startsWith(n.href);
            return (
              <Link key={n.href} href={n.href} aria-current={active ? "page" : undefined}
                className={`rounded-ax-sm px-3 py-2 text-sm ${active ? "bg-ax-surface-2 font-medium text-ax-text" : "text-ax-muted hover:bg-ax-surface-2 hover:text-ax-text"}`}>
                {t(n.key)}
              </Link>
            );
          })}
          <div className="mt-auto space-y-3 text-xs text-ax-muted">
            <div className="truncate" title={me.tenant!.name}>{me.tenant!.name}</div>
            <div className="truncate">{me.identity.name}</div>
            <LocaleSwitcher />
            <button type="button" className="text-ax-muted underline-offset-2 hover:text-ax-text hover:underline"
              onClick={async () => { await authAdapter.signOut(); router.replace("/login"); }}>{t("signOut")}</button>
          </div>
        </aside>
        <div className="min-w-0 flex-1">
          <nav className="flex gap-4 border-b border-ax-border px-4 py-3 text-sm md:hidden" aria-label={t("menu")}>
            {NAV.map((n) => <Link key={n.href} href={n.href} className="text-ax-muted">{t(n.key)}</Link>)}
          </nav>
          {children}
        </div>
      </div>
    </MeContext.Provider>
  );
}
