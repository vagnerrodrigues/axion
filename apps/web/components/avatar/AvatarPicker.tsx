"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { useMe, useUpdateMe, useUpdateTenant } from "@/components/desk/AppShell";
import { AVATAR_THEMES, resolveAvatar, type AvatarTheme } from "@/lib/avatar/themes";
import { api, type TenantInfo } from "@/lib/desk/api";
import type { AudioFrame, GlobeState } from "@/lib/livia/state";
import { AssistantAvatar } from "./AssistantAvatar";
import { ThemeMark } from "./AvatarMark";

const STATES: GlobeState[] = ["idle", "listening", "processing", "speaking", "executing", "alert"];

/** Só na pré-visualização: um áudio de mentira para mostrar como o tema reage à voz. */
function sample(): AudioFrame {
  const t = performance.now() / 1000, level = 0.28 + 0.24 * Math.sin(t * 7.3) * Math.sin(t * 2.1) + 0.08 * Math.sin(t * 17);
  return { level, low: level * 1.2, mid: level * (0.8 + 0.3 * Math.sin(t * 5)), high: level * 0.6 };
}

const VISEMES = ["A", "E", "O", "MBP", "I"] as const;
const sampleMouth = () => ({ level: sample().level, viseme: VISEMES[Math.floor(performance.now() / 140) % VISEMES.length]! });

interface PickerProps {
  value: AvatarTheme | null;
  /** O tema que vale quando `value` é null (só na escolha pessoal). */
  inherited?: AvatarTheme;
  title: string;
  lead: string;
  onPick: (theme: AvatarTheme | null) => Promise<void>;
}

/** Cartões com os temas e uma pré-visualização viva do escolhido, em qualquer estado. */
function Picker({ value, inherited, title, lead, onPick }: PickerProps) {
  const t = useTranslations("avatarThemes");
  const [state, setState] = useState<GlobeState>("idle");
  const [msg, setMsg] = useState<"saved" | "error" | null>(null);
  const [busy, setBusy] = useState(false);
  const shown = value ?? inherited!;
  const talking = state === "speaking" || state === "listening";

  async function pick(next: AvatarTheme | null) {
    setBusy(true); setMsg(null);
    try { await onPick(next); setMsg("saved"); }
    catch { setMsg("error"); }
    setBusy(false);
  }
  const option = (checked: boolean) => `flex cursor-pointer items-center gap-3 rounded-ax border p-3 text-sm has-focus-visible:outline-2 ${checked ? "border-ax-accent bg-ax-accent/10" : "border-ax-border hover:bg-ax-surface-2"}`;

  return (
    <section id="avatar" className="mb-6 rounded-ax-xl border border-ax-border bg-ax-surface p-5 shadow-ax-card">
      <h2 className="text-[15px] font-semibold tracking-tight">{title}</h2>
      <p className="mb-4 mt-1 text-sm text-ax-muted">{lead}</p>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <div role="radiogroup" aria-label={title} className="grid content-start gap-3 sm:grid-cols-2">
          {inherited !== undefined && (
            <label className={`${option(value === null)} sm:col-span-2`}>
              <input type="radio" name="avatar" className="sr-only" disabled={busy} checked={value === null} onChange={() => pick(null)} />
              <ThemeMark theme={inherited} className="size-10 flex-none rounded-full" />
              <span>{t("useDefault", { name: t(`names.${inherited}`) })}</span>
            </label>
          )}
          {AVATAR_THEMES.map((k) => (
            <label key={k} className={option(value === k)}>
              <input type="radio" name="avatar" className="sr-only" disabled={busy} checked={value === k} onChange={() => pick(k)} />
              <ThemeMark theme={k} className="size-14 flex-none rounded-full" />
              <span><b className="block font-semibold">{t(`names.${k}`)}</b><span className="text-xs text-ax-muted">{t(`hints.${k}`)}</span></span>
            </label>
          ))}
        </div>
        <figure className="min-w-0">
          <figcaption className="mb-2 text-xs text-ax-muted">{t("preview")}: {t(`names.${shown}`)}</figcaption>
          <div className="h-72 overflow-hidden rounded-ax-lg border border-ax-border bg-[#03060f]">
            <AssistantAvatar key={shown} theme={shown} state={state} audio={talking ? sample : undefined} mouth={state === "speaking" ? sampleMouth : undefined} label={t(`names.${shown}`)} />
          </div>
          <div role="group" aria-label={t("previewState")} className="mt-2 flex flex-wrap gap-1.5">
            {STATES.map((s) => (
              <button key={s} type="button" aria-pressed={state === s} onClick={() => setState(s)}
                className={`rounded-full border px-3 py-1 text-xs ${state === s ? "border-ax-accent bg-ax-accent/15" : "border-ax-border text-ax-muted hover:text-ax-text"}`}>{t(`states.${s}`)}</button>
            ))}
          </div>
        </figure>
      </div>
      <p role={msg === "error" ? "alert" : "status"} className={`mt-2 min-h-5 text-sm ${msg === "error" ? "text-ax-danger" : "text-ax-success"}`}>{msg ? t(msg) : ""}</p>
    </section>
  );
}

export function PersonalAvatarPicker() {
  const t = useTranslations("avatarThemes");
  const me = useMe();
  const update = useUpdateMe();
  const mine = me.identity.assistantAvatar ?? null;
  return (
    <Picker title={t("title")} lead={t("lead")} value={mine === null ? null : resolveAvatar(mine)} inherited={resolveAvatar(null, me.tenant?.assistantAvatar)}
      onPick={async (next) => {
        await api.patch("account/preferences", { assistantAvatar: next });
        update({ assistantAvatar: next });
      }} />
  );
}

/** Só administradores (a API recusa os demais). */
export function OrgAvatarPicker() {
  const t = useTranslations("avatarThemes");
  const me = useMe();
  const update = useUpdateTenant();
  return (
    <Picker title={t("orgTitle")} lead={t("orgLead")} value={resolveAvatar(null, me.tenant?.assistantAvatar)}
      onPick={async (next) => {
        const org = await api.patch<TenantInfo>("tenant", { assistantAvatar: next });
        update({ assistantAvatar: org.assistantAvatar });
      }} />
  );
}
