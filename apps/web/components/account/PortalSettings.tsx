"use client";

import { Monitor, Moon, Sun, type LucideIcon } from "lucide-react";
import { useFormatter, useLocale, useNow, useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { PersonalAvatarPicker } from "@/components/avatar/AvatarPicker";
import { useUpdateMe } from "@/components/desk/AppShell";
import { ghostBtn } from "@/components/desk/ui";
import { Mfa } from "@/components/settings/Settings";
import { Skeleton } from "@/components/ui/primitives";
import { usePathname, useRouter } from "@/i18n/navigation";
import { routing } from "@/i18n/routing";
import { device, EVENTS, type Account, type NotifyPrefs, type NoticeEvent, type SessionRow } from "@/lib/account";
import { api } from "@/lib/desk/api";
import { THEMES, type Theme } from "@/lib/theme";
import { Feedback, Section, type Msg } from "./Feedback";
import { useAccount } from "./MyAccount";
import { PasswordForm } from "./PasswordForm";

const THEME_ICON: Record<Theme, LucideIcon> = { dark: Moon, light: Sun, system: Monitor };

/** Configurações pessoais do portal. Cada controle grava na hora e diz se deu certo. */
export function PortalSettings() {
  const t = useTranslations("account.settings");
  const tp = useTranslations("account.profile");
  const { account, setAccount, failed } = useAccount();
  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">{t("title")}</h1>
      <p className="mb-5 mt-1 text-sm text-ax-muted">{t("lead")}</p>
      {failed ? <p role="alert" className="text-sm text-ax-danger">{tp("loadError")}</p>
        : !account ? <Skeleton className="h-64 w-full" />
        : <>
          <Appearance account={account} onChange={(theme) => setAccount((a) => a && { ...a, theme })} />
          <PersonalAvatarPicker />
          <Language />
          <Notifications account={account} onChange={(notifications) => setAccount((a) => a && { ...a, notifications })} />
          <Security account={account} />
        </>}
    </>
  );
}

function Appearance({ account, onChange }: { account: Account; onChange: (t: Theme) => void }) {
  const t = useTranslations("account.settings");
  const update = useUpdateMe();
  const [msg, setMsg] = useState<Msg>({});
  async function pick(theme: Theme) {
    const before = account.theme;
    onChange(theme); update({ theme }); setMsg({});
    try { await api.patch("account/preferences", { theme }); setMsg({ ok: t("saved") }); }
    catch { onChange(before); update({ theme: before }); setMsg({ err: t("error") }); }
  }
  return (
    <Section id="appearance" title={t("appearance")}>
      <div role="radiogroup" aria-label={t("appearance")} className="mb-2 grid gap-3 sm:grid-cols-3">
        {THEMES.map((k) => {
          const Icon = THEME_ICON[k], on = account.theme === k;
          return (
            <label key={k} className={`flex cursor-pointer items-center gap-3 rounded-ax border p-3 text-sm has-focus-visible:outline-2 ${on ? "border-ax-accent bg-ax-accent/10" : "border-ax-border hover:bg-ax-surface-2"}`}>
              <input type="radio" name="theme" className="sr-only" checked={on} onChange={() => pick(k)} />
              <Icon aria-hidden className={`size-5 ${on ? "text-ax-accent" : "text-ax-muted"}`} />{t(`themes.${k}`)}
            </label>
          );
        })}
      </div>
      <Feedback msg={msg} />
    </Section>
  );
}

function Language() {
  const t = useTranslations("account.settings");
  const tl = useTranslations("settings.profile.locales");
  const locale = useLocale();
  const router = useRouter();
  const pathname = usePathname();
  const update = useUpdateMe();
  const [msg, setMsg] = useState<Msg>({});
  async function pick(next: (typeof routing.locales)[number]) {
    setMsg({});
    try {
      await api.patch("auth/me", { locale: next });
      update({ locale: next });
      router.replace(pathname, { locale: next, scroll: false });
    } catch { setMsg({ err: t("error") }); }
  }
  return (
    <Section id="language" title={t("language")} lead={t("languageLead")}>
      <div role="radiogroup" aria-label={t("language")} className="flex flex-wrap gap-2">
        {routing.locales.map((l) => (
          <label key={l} lang={l} className={`cursor-pointer rounded-ax border px-4 py-2 text-sm has-focus-visible:outline-2 ${l === locale ? "border-ax-accent bg-ax-accent/10" : "border-ax-border hover:bg-ax-surface-2"}`}>
            <input type="radio" name="locale" className="sr-only" checked={l === locale} onChange={() => pick(l)} />{tl(l)}
          </label>
        ))}
      </div>
      <div className="mt-2"><Feedback msg={msg} /></div>
    </Section>
  );
}

function Notifications({ account, onChange }: { account: Account; onChange: (p: NotifyPrefs) => void }) {
  const t = useTranslations("account.notifications");
  const ts = useTranslations("account.settings");
  const [msg, setMsg] = useState<Msg>({});
  async function toggle(event: NoticeEvent, channel: "portal" | "email", value: boolean) {
    const before = account.notifications;
    onChange({ ...before, [event]: { ...before[event], [channel]: value } }); setMsg({});
    try {
      await api.patch("account/preferences", { notifications: { [event]: { [channel]: value } } });
      setMsg({ ok: ts("saved") });
    } catch { onChange(before); setMsg({ err: ts("error") }); }
  }
  const cell = (event: NoticeEvent, channel: "portal" | "email") => {
    const off = channel === "email" && !account.emailAvailable;
    return (
      <td className="w-24 py-3 text-center">
        <input type="checkbox" className="size-4 accent-ax-accent disabled:opacity-40" disabled={off} checked={!off && account.notifications[event][channel]}
          aria-label={t("channel", { event: t(`events.${event}`), channel: t(channel) })} aria-describedby={off ? "email-off" : undefined}
          onChange={(e) => toggle(event, channel, e.target.checked)} />
      </td>
    );
  };
  return (
    <Section id="notifications" title={t("title")} lead={t("lead")}>
      <table className="w-full text-sm">
        <thead className="text-xs text-ax-muted">
          <tr><th className="pb-2 text-left font-normal">{t("event")}</th><th className="pb-2 font-normal">{t("portal")}</th><th className="pb-2 font-normal">{t("email")}</th></tr>
        </thead>
        <tbody>
          {EVENTS.map((e) => <tr key={e} className="border-t border-ax-border"><th scope="row" className="py-3 pr-2 text-left font-normal">{t(`events.${e}`)}</th>{cell(e, "portal")}{cell(e, "email")}</tr>)}
        </tbody>
      </table>
      {!account.emailAvailable && <p id="email-off" className="mt-2 text-xs text-ax-warning">{t("emailUnavailable")}</p>}
      <div className="mt-2"><Feedback msg={msg} /></div>
    </Section>
  );
}

function Security({ account }: { account: Account }) {
  const t = useTranslations("account.settings");
  const format = useFormatter();
  const [reload, setReload] = useState(0);
  return (
    <div id="security" className="scroll-mt-24">
      <Section title={t("password")} lead={t("passwordLead")}><PasswordForm onChanged={() => setReload((n) => n + 1)} /></Section>
      {account.mfaAvailable || account.mfaEnabled ? <Mfa /> : <p className="mb-5 rounded-ax border border-ax-border p-4 text-sm text-ax-muted">{t("mfaUnavailable")}</p>}
      <Sessions key={reload} />
      <Section title={t("info")}>
        <dl className="grid gap-2 text-sm sm:grid-cols-[14rem_1fr]">
          <dt className="text-ax-muted">{t("created")}</dt><dd>{format.dateTime(new Date(account.createdAt), { dateStyle: "long" })}</dd>
          <dt className="text-ax-muted">{t("mfa")}</dt><dd>{account.mfaEnabled ? t("on") : t("off")}</dd>
        </dl>
      </Section>
    </div>
  );
}

function Sessions() {
  const t = useTranslations("account.sessions");
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const [rows, setRows] = useState<SessionRow[] | null>(null);
  const [msg, setMsg] = useState<Msg>({});
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api.get<SessionRow[]>("account/sessions").then(setRows, () => setMsg({ err: t("error") })), [t]);
  useEffect(() => { void load(); }, [load]);
  async function end(id: string | null) {
    setBusy(true); setMsg({});
    try {
      if (id) await api.del(`account/sessions/${id}`); else await api.post("account/sessions/revoke-others", {});
      setMsg({ ok: t("ended") });
      await load();
    } catch { setMsg({ err: t("error") }); }
    setBusy(false);
  }
  return (
    <Section title={t("title")}>
      {!rows ? <Skeleton className="h-16 w-full" /> : (
        <ul className="divide-y divide-ax-border">
          {rows.map((s) => {
            const d = device(s.userAgent);
            return (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
                <div>
                  <p className="font-medium">{d ? t("browserOn", d) : t("unknown")}
                    {s.current && <span className="ml-2 rounded bg-ax-success/15 px-2 py-0.5 text-xs text-ax-success">{t("current")}</span>}</p>
                  <p className="text-xs text-ax-muted">
                    {[s.ip, t("since", { when: format.dateTime(new Date(s.createdAt), { dateStyle: "short", timeStyle: "short" }) }),
                      s.lastSeenAt && !s.current ? t("lastSeen", { when: format.relativeTime(new Date(s.lastSeenAt), now) }) : null].filter(Boolean).join(" · ")}
                  </p>
                </div>
                {!s.current && <button type="button" className={ghostBtn} disabled={busy} onClick={() => end(s.id)}>{t("end")}</button>}
              </li>
            );
          })}
        </ul>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        {rows && rows.length > 1 && <button type="button" className={ghostBtn} disabled={busy} onClick={() => end(null)}>{t("endOthers")}</button>}
        <Feedback msg={msg} />
      </div>
    </Section>
  );
}
