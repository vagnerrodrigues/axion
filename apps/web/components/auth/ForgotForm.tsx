"use client";

import { useTranslations } from "next-intl";
import { useState, type FormEvent } from "react";
import { API_INIT, API_URL } from "@/lib/auth/adapter";
import css from "./login.module.css";

/** "Esqueci a senha": a resposta é a mesma exista a conta ou não. */
export function ForgotForm({ initial }: { initial: string }) {
  const t = useTranslations("auth.forgot");
  const [email, setEmail] = useState(initial);
  const [state, setState] = useState<"idle" | "busy" | "sent" | "disabled" | "error">("idle");

  async function submit(e: FormEvent) {
    e.preventDefault(); setState("busy");
    try {
      const r = await fetch(`${API_URL}/v1/auth/password-reset`, { ...API_INIT, method: "POST", body: JSON.stringify({ email: email.trim() }) });
      if (!r.ok) return setState("error");
      setState(((await r.json()) as { emailEnabled: boolean }).emailEnabled ? "sent" : "disabled");
    } catch { setState("error"); }
  }

  if (state === "sent" || state === "disabled") return <p className={css.lead} role="status">{t(state)}</p>;
  return (
    <form onSubmit={submit}>
      <p className={css.lead}>{t("lead")}</p>
      <div className={css.field}>
        <label htmlFor="forgot-email">{t("email")}</label>
        <div className={css.input}><input id="forgot-email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></div>
      </div>
      {state === "error" && <p className={css.lead} role="alert">{t("error")}</p>}
      <button className={`${css.btn} ${css.pri}`} type="submit" disabled={state === "busy"}>{t("send")}</button>
    </form>
  );
}
