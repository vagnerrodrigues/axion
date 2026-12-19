"use client";

import { useTranslations } from "next-intl";
import { Link, usePathname } from "@/i18n/navigation";

const TABS = [
  { href: "/platform", key: "tenants" },
  { href: "/platform/audit", key: "audit" },
  { href: "/platform/system", key: "system" },
  { href: "/platform/operators", key: "operators" },
] as const;

/** Abas do Console da plataforma. */
export function PlatformTabs() {
  const t = useTranslations("platform.tabs");
  const pathname = usePathname();
  return (
    <nav className="-mt-2 mb-6 flex gap-1 border-b border-ax-border text-sm" aria-label={t("label")}>
      {TABS.map((x) => {
        const active = x.href === "/platform" ? pathname === "/platform" || pathname.startsWith("/platform/tenants") : pathname.startsWith(x.href);
        return (
          <Link key={x.href} href={x.href} aria-current={active ? "page" : undefined}
            className={`-mb-px border-b-2 px-3 py-2 ${active ? "border-ax-accent font-medium text-ax-text" : "border-transparent text-ax-muted hover:text-ax-text"}`}>
            {t(x.key)}
          </Link>
        );
      })}
    </nav>
  );
}
