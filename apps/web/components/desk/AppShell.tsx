"use client";

import { hasLocale, useFormatter, useLocale, useNow, useTranslations } from "next-intl";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Menu, Sparkles, X } from "lucide-react";
import { AssistantPanel } from "@/components/assistant/AssistantPanel";
import { AxionMark } from "@/components/auth/AxionMark";
import { AxionLogo } from "@/components/shell/AxionLogo";
import { NoticesButton, useNotices } from "@/components/shell/Notices";
import { Sidebar } from "@/components/shell/Sidebar";
import { usePathname, useRouter } from "@/i18n/navigation";
import { routing } from "@/i18n/routing";
import { ROUTES, type AiStatus } from "@/lib/assistant/api";
import { AuthError, authAdapter, type Me } from "@/lib/auth/adapter";
import { api } from "@/lib/desk/api";
import { CommandSearch, openSearch } from "@/components/dashboard/CommandSearch";
import { PortalShell } from "@/components/portal/PortalShell";
import { AnnouncementBar } from "./AnnouncementBar";
import { applyTheme, restoreTheme, watchSystemTheme } from "@/lib/theme";

const MeContext = createContext<Me | null>(null);
export const useMe = () => useContext(MeContext)!;
const UpdateMeContext = createContext<(patch: Partial<Me["identity"]>) => void>(() => {});
/** Depois de salvar perfil ou preferência: o cabeçalho e as telas refletem na hora. */
export const useUpdateMe = () => useContext(UpdateMeContext);
const UpdateTenantContext = createContext<(patch: Partial<NonNullable<Me["tenant"]>>) => void>(() => {});
/** Dado da organização alterado numa tela: menu e assistente mudam sem recarregar. */
export const useUpdateTenant = () => useContext(UpdateTenantContext);
/** IA no portal: null enquanto confere, depois se está ligada para a organização. */
const PortalAiContext = createContext<boolean | null>(null);
export const usePortalAi = () => useContext(PortalAiContext);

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
  const [drawer, setDrawer] = useState(false);
  const [assistant, setAssistant] = useState(false);
  const tas = useTranslations("assistant");
  // Assistente: equipe da organização. O modo suporte é só leitura e não conversa em nome do cliente.
  // No portal, o cliente só vê o botão quando a IA está ligada para a organização; em "Abrir chamado" a conversa já é a tela.
  const isPortal = !!me?.tenant && me.role === "requester";
  const [portalAi, setPortalAi] = useState<boolean | null>(null);
  const notices = useNotices(!!me?.tenant);
  const hasAssistant = isPortal ? portalAi === true && pathname !== "/portal/new" : !!me?.tenant && !me.support;

  useEffect(() => {
    let alive = true;
    authAdapter.me().then((m) => {
      if (!alive) return;
      if (!m?.tenant && !m?.platformAdmin) router.replace("/login");
      else setMe(m);
    }, (e) => alive && setFailed(e instanceof AuthError && e.code === "rate_limited" ? "busy" : "error"));
    return () => { alive = false; };
  }, [router]);

  const updateMe = useCallback((patch: Partial<Me["identity"]>) => setMe((m) => m && { ...m, identity: { ...m.identity, ...patch } }), []);

  const updateTenant = useCallback((patch: Partial<NonNullable<Me["tenant"]>>) => setMe((m) => m?.tenant ? { ...m, tenant: { ...m.tenant, ...patch } } : m), []);

  useLayoutEffect(restoreTheme, [locale]);

  // Aparência escolhida pela pessoa; em "sistema", acompanha a troca do computador.
  const theme = me?.identity.theme;
  useEffect(() => {
    if (!theme) return;
    applyTheme(theme);
    return theme === "system" ? watchSystemTheme() : undefined;
  }, [theme, locale]);

  // Portal: o idioma salvo vale em qualquer aparelho. Só ao entrar; depois quem troca é a tela de configurações.
  const entered = useRef(false);
  useEffect(() => {
    if (!me || entered.current) return;
    entered.current = true;
    const saved = me.identity.locale;
    if (me.role === "requester" && saved && saved !== locale && hasLocale(routing.locales, saved)) router.replace(pathname, { locale: saved });
  }, [me, locale, pathname, router]);

  useEffect(() => {
    if (!isPortal) return;
    let alive = true;
    api.get<AiStatus>(ROUTES.portal.status).then((s) => alive && setPortalAi(s.enabled && s.available), () => alive && setPortalAi(false));
    return () => { alive = false; };
  }, [isPortal]);

  // Gaveta do celular: fecha com Esc (e ao navegar, pelo onNavigate da Sidebar).
  useEffect(() => {
    if (!drawer) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setDrawer(false);
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [drawer]);

  // Ctrl/⌘ J abre e fecha o assistente em qualquer tela.
  useEffect(() => {
    if (!hasAssistant) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "j") { e.preventDefault(); setAssistant((o) => !o); }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [hasAssistant]);

  useEffect(() => {
    if (me && !me.tenant && !MASTER_PATHS.some((x) => pathname.startsWith(x))) router.replace("/platform");
    // Cliente (solicitante) só usa o portal.
    if (me?.tenant && me.role === "requester" && !pathname.startsWith("/portal")) router.replace("/portal");
    if (me?.tenant && me.role !== "requester" && pathname.startsWith("/portal")) router.replace("/");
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
  const signOut = async () => { await authAdapter.signOut(); applyTheme("dark"); router.replace("/login"); };
  if (me.role === "requester") {
    if (!pathname.startsWith("/portal")) return null; // o efeito acima leva ao portal
    return <MeContext.Provider value={me}><UpdateMeContext.Provider value={updateMe}><UpdateTenantContext.Provider value={updateTenant}><PortalAiContext.Provider value={portalAi}>
      <div className="flex min-h-screen">
        <div className="min-w-0 flex-1">
          <PortalShell me={me} notices={notices} onSignOut={signOut} onAssistant={hasAssistant ? () => setAssistant((o) => !o) : undefined} assistantOpen={assistant}><AnnouncementBar />{children}</PortalShell>
        </div>
        {hasAssistant && <AssistantPanel audience="portal" open={assistant} onClose={() => setAssistant(false)} />}
      </div>
    </PortalAiContext.Provider></UpdateTenantContext.Provider></UpdateMeContext.Provider></MeContext.Provider>;
  }
  if (pathname.startsWith("/portal")) return null; // equipe não usa o portal: o efeito acima leva ao início
  return (
    <MeContext.Provider value={me}><UpdateMeContext.Provider value={updateMe}><UpdateTenantContext.Provider value={updateTenant}>
      <div className="flex min-h-screen">
        <aside className="sticky top-0 z-30 hidden print:!hidden h-dvh w-[var(--ax-sidebar-w)] shrink-0 border-r border-ax-border bg-ax-sidebar md:block">
          <Sidebar me={me} notices={master ? undefined : notices} onSearch={master ? undefined : openSearch} onSignOut={signOut} onAssistant={hasAssistant ? () => setAssistant((o) => !o) : undefined} assistantOpen={assistant} />
        </aside>
        {drawer && (
          <div className="fixed inset-0 z-50 md:hidden" role="dialog" aria-modal="true" aria-label={t("menu")}>
            <button type="button" aria-label={t("close")} className="ax-enter absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setDrawer(false)} />
            <aside className="ax-enter absolute inset-y-0 left-0 w-[min(85vw,var(--ax-sidebar-w))] border-r border-ax-border bg-ax-sidebar shadow-ax-pop">
              <Sidebar me={me} onSearch={master ? undefined : () => { setDrawer(false); openSearch(); }} onSignOut={signOut} onNavigate={() => setDrawer(false)}
                onAssistant={hasAssistant ? () => { setDrawer(false); setAssistant(true); } : undefined} assistantOpen={assistant} />
            </aside>
          </div>
        )}
        <div className="min-w-0 flex-1">
          <div className="sticky top-0 z-40 flex h-14 print:!hidden items-center gap-3 border-b border-ax-border bg-ax-sidebar/90 px-4 backdrop-blur md:hidden">
            <button type="button" aria-label={t("menu")} aria-expanded={drawer} onClick={() => setDrawer(true)}
              className="grid size-9 place-items-center rounded-ax-sm text-ax-muted hover:bg-ax-surface-2 hover:text-ax-text">
              {drawer ? <X className="size-5" /> : <Menu className="size-5" />}
            </button>
            <AxionLogo size={22} />
            {!master && <div className="ml-auto"><NoticesButton state={notices} side="right" readOnly={!!me.support} /></div>}
            {hasAssistant && (
              <button type="button" onClick={() => setAssistant(true)} aria-expanded={assistant}
                className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-ax border border-ax-accent/40 bg-ax-accent/10 px-2.5 text-xs font-medium text-ax-text">
                <Sparkles aria-hidden className="size-4 text-ax-accent" />{me?.tenant?.assistantName ? tas("talkTo", { name: me.tenant.assistantName }) : tas("open")}
              </button>
            )}
          </div>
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
        {hasAssistant && <AssistantPanel open={assistant} onClose={() => setAssistant(false)} />}
        {!master && <CommandSearch />}
      </div>
    </UpdateTenantContext.Provider></UpdateMeContext.Provider></MeContext.Provider>
  );
}
