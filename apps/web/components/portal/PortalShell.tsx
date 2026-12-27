"use client";

import { BookOpen, CircleCheck, CirclePlus, Headset, House, Info, LayoutGrid, Package, Settings, Sparkles, WifiOff, type LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import dynamic from "next/dynamic";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { UserMenu } from "@/components/account/UserMenu";
import { AxionLogo } from "@/components/shell/AxionLogo";
import { NoticesButton, type NoticesState } from "@/components/shell/Notices";
import { Link, usePathname } from "@/i18n/navigation";
import type { Me } from "@/lib/auth/adapter";

// A personagem 3D (three.js + modelo) só é baixada quando o menu lateral aparece, depois da tela pronta.
const AssistantAvatar = dynamic(() => import("@/components/avatar/AssistantAvatar").then((m) => m.AssistantAvatar), { ssr: false });

const useMedia = (query: string) => useSyncExternalStore(
  (on) => { const m = matchMedia(query); m.addEventListener("change", on); return () => m.removeEventListener("change", on); },
  () => matchMedia(query).matches, () => false);
const useOnline = () => useSyncExternalStore(
  (on) => { addEventListener("online", on); addEventListener("offline", on); return () => { removeEventListener("online", on); removeEventListener("offline", on); }; },
  () => navigator.onLine, () => true);

interface Item { href: string; label: string; icon: LucideIcon; active: boolean; narrowOnly?: boolean }

/** Moldura do portal do cliente: barra superior, menu lateral com o assistente (telas largas) e rodapé de status. */
export function PortalShell({ me, notices, onSignOut, onAssistant, assistantOpen, children }:
  { me: Me; notices: NoticesState; onSignOut: () => void; onAssistant?: () => void; assistantOpen?: boolean; children: ReactNode }) {
  const t = useTranslations("portal");
  const tas = useTranslations("assistant");
  const pathname = usePathname();
  const all = useSearchParams().get("all") === "1";
  const name = me.tenant?.assistantName;
  const talk = name ? tas("talkTo", { name }) : tas("open");
  const home = pathname === "/portal";
  const mine = pathname.startsWith("/portal/tickets") || (pathname.startsWith("/portal/requests") && !pathname.startsWith("/portal/requests/new"));
  const catalog = pathname.startsWith("/portal/catalog") || pathname.startsWith("/portal/requests/new");
  const knowledge = pathname.startsWith("/portal/knowledge");
  const top: Item[] = [
    { href: "/portal", label: t("nav.tickets"), icon: Headset, active: home || mine },
    { href: "/portal/new", label: t("nav.new"), icon: CirclePlus, active: pathname.startsWith("/portal/new") },
    { href: "/portal/catalog", label: t("nav.catalog"), icon: LayoutGrid, active: catalog },
    // Sem menu lateral, o conhecimento precisa estar aqui.
    { href: "/portal/knowledge", label: t("nav.knowledge"), icon: BookOpen, active: knowledge, narrowOnly: true },
  ];
  const side: Item[] = [
    { href: "/portal", label: t("nav.home"), icon: House, active: home && !all },
    { href: "/portal?all=1", label: t("nav.all"), icon: Headset, active: (home && all) || mine },
    { href: "/portal/catalog", label: t("nav.catalog"), icon: Package, active: catalog },
    { href: "/portal/knowledge", label: t("nav.knowledge"), icon: BookOpen, active: knowledge },
    { href: "/portal/settings", label: t("nav.settings"), icon: Settings, active: pathname.startsWith("/portal/settings") },
  ];
  return (
    <div className="ax-portal flex min-h-dvh flex-col">
      <header className="sticky top-0 z-40 border-b border-ax-border bg-ax-sidebar/85 backdrop-blur">
        <div className="flex flex-wrap items-center gap-x-3 px-4 lg:flex-nowrap lg:px-0 lg:pr-6">
          <Link href="/portal" className="flex h-16 flex-none items-center lg:w-[var(--ax-portal-side)] lg:px-8"><AxionLogo size={24} /></Link>
          <nav aria-label={t("nav.label")} className="order-last -mx-4 flex w-[calc(100%+2rem)] overflow-x-auto text-sm lg:order-none lg:mx-0 lg:w-auto lg:min-w-0 lg:[scrollbar-width:none]">
            <Link href="/portal" className="hidden h-16 items-center gap-2.5 whitespace-nowrap px-5 text-ax-muted hover:text-ax-text xl:flex">
              <House aria-hidden className="size-5" /><span className="max-w-40 truncate">{me.tenant?.name}</span></Link>
            {top.map(({ href, label, icon: Icon, active, narrowOnly }) => (
              <Link key={href} href={href} aria-current={active ? "page" : undefined}
                className={`relative flex h-11 flex-none items-center gap-2.5 whitespace-nowrap px-2 text-[13px] transition-colors sm:px-3.5 sm:text-sm lg:h-16 lg:gap-2 lg:px-3 xl:px-5 ${narrowOnly ? "lg:hidden" : ""} ${active ? "font-semibold text-ax-text" : "text-ax-muted hover:text-ax-text"}`}>
                <Icon aria-hidden className={`hidden size-5 sm:block ${active ? "text-ax-accent" : ""}`} />{label}
                {active && <span aria-hidden className="absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-ax-accent shadow-ax-accent" />}
              </Link>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-2 sm:gap-3">
            {onAssistant && (
              <button type="button" onClick={onAssistant} aria-expanded={assistantOpen} aria-label={talk} title="Ctrl J"
                className="inline-flex h-9 items-center gap-2 whitespace-nowrap rounded-ax border border-ax-accent/40 bg-ax-accent/10 px-3 text-sm font-medium transition-colors duration-150 hover:bg-ax-accent/20">
                <Sparkles aria-hidden className="size-4 text-ax-accent" /><span className="hidden xl:inline">{talk}</span>
              </button>
            )}
            <NoticesButton state={notices} side="end" />
            <span aria-hidden className="h-6 w-px bg-ax-border" />
            <UserMenu me={me} onSignOut={onSignOut} />
          </div>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <SideMenu items={side} talk={talk} onAssistant={onAssistant} assistantOpen={assistantOpen} />
        <div className="flex min-w-0 flex-1 flex-col">
          <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-7 sm:px-8">{children}</main>
          <StatusBar onAssistant={onAssistant} name={name} />
        </div>
      </div>
    </div>
  );
}

function SideMenu({ items, talk, onAssistant, assistantOpen }: { items: Item[]; talk: string; onAssistant?: () => void; assistantOpen?: boolean }) {
  const t = useTranslations("portal");
  const wide = useMedia("(min-width: 64rem)");
  // Na abertura de chamado o globo já é a própria conversa.
  const inCall = usePathname() === "/portal/new";
  // Espera a tela ficar pronta: a lista de chamados vem antes do globo.
  const [ready, setReady] = useState(false);
  useEffect(() => { const id = setTimeout(() => setReady(true), 600); return () => clearTimeout(id); }, []);
  if (!wide) return null;
  // Com a conversa aberta o globo já está lá: não mantém duas cenas 3D na memória.
  const face = <span className="block h-52 w-full overflow-hidden bg-[#020714] [mask-image:linear-gradient(to_bottom,#000_82%,transparent)] [@media(max-height:700px)]:h-44">
    {ready && !assistantOpen && !inCall && <AssistantAvatar />}</span>;
  return (
    <aside className="sticky top-16 flex h-[calc(100dvh-4rem)] w-[var(--ax-portal-side)] flex-none flex-col overflow-y-auto border-r border-ax-border bg-ax-sidebar/70 print:hidden">
      {onAssistant
        ? <button type="button" onClick={onAssistant} aria-label={talk} title={talk} className="block w-full flex-none transition-[filter] hover:brightness-125">{face}</button>
        : <div aria-hidden className="flex-none">{face}</div>}
      <nav aria-label={t("nav.side")} className="grid gap-1 px-2 py-3">
        {items.map(({ href, label, icon: Icon, active }) => (
          <Link key={href} href={href} aria-current={active ? "page" : undefined}
            className={`flex h-12 items-center gap-4 rounded-ax-lg border-l-[3px] px-5 text-sm transition-colors ${active ? "border-ax-accent bg-ax-accent/10 font-semibold text-ax-accent" : "border-transparent text-ax-muted hover:bg-ax-surface-2 hover:text-ax-text"}`}>
            <Icon aria-hidden className="size-5" />{label}
          </Link>
        ))}
      </nav>
      <div className="mx-2 mb-3 mt-auto rounded-ax-xl border border-ax-border bg-[radial-gradient(120%_90%_at_100%_100%,color-mix(in_srgb,var(--ax-accent)_28%,transparent),transparent_55%)] p-5 [@media(max-height:780px)]:hidden">
        <AxionLogo size={18} />
        <p className="mt-2 max-w-40 text-xs leading-relaxed text-ax-muted">{t("shell.tagline")}</p>
      </div>
    </aside>
  );
}

/** Só diz o que é verdade: a conexão do aparelho e se o assistente está ligado para a organização. */
function StatusBar({ onAssistant, name }: { onAssistant?: () => void; name?: string | null }) {
  const t = useTranslations("portal.shell");
  const online = useOnline();
  return (
    <footer className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t border-ax-border bg-ax-sidebar/70 px-4 py-3 text-xs text-ax-muted backdrop-blur sm:px-8 lg:sticky lg:bottom-0 print:hidden">
      <p role="status" className="flex items-center gap-2.5">
        {online ? <CircleCheck aria-hidden className="size-4 text-ax-success" /> : <WifiOff aria-hidden className="size-4 text-ax-danger" />}
        <span className="text-ax-text">{t(online ? "connected" : "offline")}</span><span aria-hidden className="text-ax-border-strong">|</span>
        <span>{t(onAssistant ? "assistantOnline" : "portal")}</span>
      </p>
      <p className="flex items-center gap-2">
        <Info aria-hidden className="size-4 text-ax-info" />
        {onAssistant
          ? <span>{t("help")} <button type="button" onClick={onAssistant} className="font-semibold text-ax-info hover:underline">{name ?? "AXION"}</button></span>
          : <span>{t("helpNoAi")} <Link href="/portal/new" className="font-semibold text-ax-info hover:underline">{t("openTicket")}</Link></span>}
      </p>
    </footer>
  );
}
