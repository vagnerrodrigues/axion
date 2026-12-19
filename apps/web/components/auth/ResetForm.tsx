"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState, type FormEvent } from "react";
import { Link } from "@/i18n/navigation";
import { API_INIT, API_URL } from "@/lib/auth/adapter";
import css from "./login.module.css";

const MIN_PASSWORD = 12; // mesma regra da API

type State = { kind: "loading" } | { kind: "invalid" } | { kind: "ready"; token: string; email: string } | { kind: "done" };

/** Redefinição de senha por link (uso único). O token vem no fragmento (#) e só vai para a API. */
export function ResetForm() {
  const t = useTranslations("auth");
  const [state, setState] = useState<State>({ kind: "loading" });
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const token = decodeURIComponent(location.hash.slice(1));
    const done = (s: State) => alive && setState(s);
    if (!token) { queueMicrotask(() => done({ kind: "invalid" })); return () => { alive = false; }; }
    fetch(`${API_URL}/v1/auth/password-reset/${encodeURIComponent(token)}`, API_INIT).then(async (r) => {
      done(r.ok ? { kind: "ready", token, email: ((await r.json()) as { email: string }).email } : { kind: "invalid" });
    }, () => done({ kind: "invalid" }));
    return () => { alive = false; };
  }, []);

  if (state.kind === "loading") return <section className={css.view}><p className={css.lead}>{t("invite.loading")}</p></section>;
  if (state.kind === "invalid" || state.kind === "done")
    return (
      <section className={css.view}>
        <h2>{t(state.kind === "done" ? "reset.doneTitle" : "reset.invalidTitle")}</h2>
        <p className={css.lead}>{t(state.kind === "done" ? "reset.done" : "reset.invalid")}</p>
        <Link className={`${css.btn} ${css.pri}`} href="/login">{t("invite.goLogin")}</Link>
      </section>
    );

  const { token, email } = state;
  async function onSubmit(ev: FormEvent) {
    ev.preventDefault(); setErr(null);
    if (password.length < MIN_PASSWORD) return setErr(t("signup.errors.password", { min: MIN_PASSWORD }));
    if (password !== confirm) return setErr(t("reset.mismatch"));
    setBusy(true);
    try {
      const r = await fetch(`${API_URL}/v1/auth/password-reset/${encodeURIComponent(token)}`, { ...API_INIT, method: "POST", body: JSON.stringify({ newPassword: password }) });
      if (r.ok) { history.replaceState(null, "", location.pathname); setState({ kind: "done" }); return; }
      setErr(r.status === 410 ? t("reset.invalid") : r.status === 429 ? t("invite.tooMany") : t("errors.generic"));
    } catch { setErr(t("errors.generic")); }
    setBusy(false);
  }

  return (
    <section className={css.view}>
      <h2>{t("reset.title")}</h2>
      <p className={css.lead}>{t("reset.lead", { email })}</p>
      <form onSubmit={onSubmit} noValidate>
        <input type="email" autoComplete="username" value={email} readOnly hidden />
        <div className={css.field}>
          <label htmlFor="password">{t("reset.password")}</label>
          <input id="password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} aria-describedby="password-help" />
          <div className={css.hint} id="password-help">{t("signup.passwordHelp", { min: MIN_PASSWORD, count: password.length })}</div>
        </div>
        <div className={css.field}>
          <label htmlFor="confirm">{t("reset.confirm")}</label>
          <input id="confirm" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </div>
        {err && <div className={`${css.hint} ${css.err}`} role="alert">{err}</div>}
        <button className={`${css.btn} ${css.pri}`} type="submit" disabled={busy} style={{ marginTop: 8 }}>
          {busy ? <span className={css.spin} aria-hidden="true" /> : null}{t("reset.submit")}
        </button>
      </form>
    </section>
  );
}
