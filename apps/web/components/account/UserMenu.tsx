"use client";

import { Bell, ChevronDown, LogOut, Settings, UserRound } from "lucide-react";
import { useTranslations } from "next-intl";
import { usePopover } from "@/components/desk/ticket/parts";
import { Link, usePathname } from "@/i18n/navigation";
import type { Me } from "@/lib/auth/adapter";
import { UserAvatar } from "./UserAvatar";

const LINKS = [
  { href: "/portal/account", key: "account", icon: UserRound },
  { href: "/portal/settings", key: "settings", icon: Settings },
  { href: "/portal/notifications", key: "notifications", icon: Bell },
] as const;

/** Avatar no canto do cabeçalho: quem sou, minha conta, preferências e sair. */
export function UserMenu({ me, onSignOut }: { me: Me; onSignOut: () => void }) {
  const t = useTranslations("account.menu");
  const [open, setOpen, box] = usePopover();
  const pathname = usePathname();
  const { name, email, avatarVersion } = me.identity;
  const item = "flex w-full items-center gap-3 rounded-ax-sm px-3 py-2.5 text-left text-sm transition-colors hover:bg-ax-surface-2";
  return (
    <div ref={box} className="relative">
      <button type="button" aria-haspopup="true" aria-expanded={open} aria-label={t("open", { name })} onClick={() => setOpen(!open)}
        className="flex items-center gap-2 rounded-full p-0.5 text-sm hover:bg-ax-surface-2 sm:pr-2">
        <UserAvatar name={name} version={avatarVersion} />
        <span className="hidden max-w-32 truncate lg:inline">{name}</span>
        <ChevronDown aria-hidden className={`hidden size-4 text-ax-muted transition-transform sm:block ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div className="ax-enter absolute right-0 top-full z-50 mt-2 w-72 overflow-hidden rounded-ax-lg border border-ax-border bg-ax-surface shadow-ax-pop">
          <div className="flex items-center gap-3 border-b border-ax-border p-4">
            <UserAvatar name={name} version={avatarVersion} size={44} />
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold" title={name}>{name}</p>
              <p className="truncate text-xs text-ax-muted" title={email}>{email}</p>
            </div>
          </div>
          <ul className="p-1.5">
            {LINKS.map(({ href, key, icon: Icon }) => (
              <li key={key}>
                <Link href={href} onClick={() => setOpen(false)} aria-current={pathname === href ? "page" : undefined} className={`${item} ${pathname === href ? "bg-ax-surface-2" : ""}`}>
                  <Icon aria-hidden className={`size-4 ${pathname === href ? "text-ax-accent" : "text-ax-muted"}`} />{t(key)}
                </Link>
              </li>
            ))}
          </ul>
          <div className="border-t border-ax-border p-1.5">
            <button type="button" onClick={onSignOut} className={item}><LogOut aria-hidden className="size-4 text-ax-muted" />{t("signOut")}</button>
          </div>
        </div>
      )}
    </div>
  );
}
