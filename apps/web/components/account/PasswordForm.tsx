"use client";

import { useTranslations } from "next-intl";
import { useState, type FormEvent } from "react";
import { btn, input } from "@/components/desk/ui";
import { api, ApiError } from "@/lib/desk/api";

/** Troca de senha (a mesma para equipe e portal). A API encerra as outras sessões. */
export function PasswordForm({ onChanged }: { onChanged?: () => void }) {
  const t = useTranslations("settings.profile");
  const [pwd, setPwd] = useState({ current: "", next: "" });
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault(); setMsg({});
    if (pwd.next.length < 12) return setMsg({ err: t("passwordShort", { min: 12 }) });
    setBusy(true);
    try {
      await api.post("auth/password", { currentPassword: pwd.current, newPassword: pwd.next });
      setPwd({ current: "", next: "" }); setMsg({ ok: t("passwordChanged") }); onChanged?.();
    } catch (x) {
      setMsg({ err: x instanceof ApiError && x.status === 401 ? t("passwordWrong") : x instanceof ApiError && x.status === 429 ? t("tooMany") : t("error") });
    }
    setBusy(false);
  }
  return (
    <form onSubmit={submit} className="grid max-w-md gap-4">
      <label className="grid gap-1 text-sm">{t("currentPassword")}<input className={input} type="password" autoComplete="current-password" value={pwd.current} onChange={(e) => setPwd((s) => ({ ...s, current: e.target.value }))} required /></label>
      <label className="grid gap-1 text-sm">{t("newPassword")}<input className={input} type="password" autoComplete="new-password" value={pwd.next} onChange={(e) => setPwd((s) => ({ ...s, next: e.target.value }))} required /></label>
      <div className="flex flex-wrap items-center gap-3">
        <button className={btn} type="submit" disabled={busy}>{t("changePassword")}</button>
        {msg.err && <p role="alert" className="text-sm text-ax-danger">{msg.err}</p>}
        {msg.ok && <p role="status" className="text-sm text-ax-success">{msg.ok}</p>}
      </div>
    </form>
  );
}
