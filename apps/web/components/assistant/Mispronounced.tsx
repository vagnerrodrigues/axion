"use client";

import { AudioLines, Volume2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { iconBtn } from "@/components/desk/ticket/parts";
import { btn, input } from "@/components/desk/ui";
import { previewVoice } from "@/lib/assistant/voice";
import { api, type TenantInfo } from "@/lib/desk/api";

/** "Falou errado": ensina a voz na própria conversa. O par entra no dicionário de pronúncia da organização. */
export function Mispronounced() {
  const t = useTranslations("assistant.teach");
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "saved" | "failed" | "full" | "invalid">("idle");

  async function save() {
    setState("busy");
    try {
      const org = await api.get<TenantInfo>("tenant");
      const rest = org.voicePronunciations.filter((p) => p.from.toLocaleLowerCase() !== from.trim().toLocaleLowerCase());
      if (rest.length >= 50) return setState("full");
      await api.patch("tenant", { voicePronunciations: [...rest, { from: from.trim(), to: to.trim() }] });
      setState("saved"); setOpen(false); setFrom(""); setTo("");
    } catch (e) { setState((e as { status?: number }).status === 400 ? "invalid" : "failed"); }
  }

  return (
    <div className="mt-1">
      <button type="button" className="flex items-center gap-1.5 text-xs text-ax-muted hover:text-ax-text" aria-expanded={open} onClick={() => { setOpen((v) => !v); setState("idle"); }}>
        <AudioLines aria-hidden className="size-3.5" />{t("open")}
      </button>
      {open && (
        <form className="mt-2 grid gap-2" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <input className={input} aria-label={t("from")} placeholder={t("from")} value={from} maxLength={40} required autoFocus onChange={(e) => setFrom(e.target.value)} />
          <div className="flex items-center gap-2">
            <input className={`${input} min-w-0 flex-1`} aria-label={t("to")} placeholder={t("to")} value={to} maxLength={60} required onChange={(e) => setTo(e.target.value)} />
            <button type="button" className={iconBtn} aria-label={t("listen")} title={t("listen")} disabled={!to.trim()} onClick={() => void previewVoice(to.trim(), locale).catch(() => setState("failed"))}><Volume2 aria-hidden className="size-4" /></button>
          </div>
          <button type="submit" className={`${btn} justify-self-start`} disabled={state === "busy" || !from.trim() || !to.trim()}>{t("save")}</button>
        </form>
      )}
      {(state === "saved" || state === "failed" || state === "full" || state === "invalid") && <p role="status" className={`mt-1 text-xs ${state === "saved" ? "text-ax-success" : "text-ax-danger"}`}>{t(state)}</p>}
    </div>
  );
}
