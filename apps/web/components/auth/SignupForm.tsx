"use client";

import { useLocale, useTranslations } from "next-intl";
import { useState, type FormEvent } from "react";
import { Link, useRouter } from "@/i18n/navigation";
import { AuthError, authAdapter, type SignUpInput } from "@/lib/auth/adapter";
import css from "./login.module.css";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MIN_PASSWORD = 12; // same rule as the API (signupSchema)

type Field = "name" | "email" | "tenantName" | "password";
type Errors = Partial<Record<Field | "form", string>>;

/** First access: creates the organization and its admin account, then signs in. */
export function SignupForm() {
  const t = useTranslations("auth");
  const locale = useLocale() as SignUpInput["locale"];
  const router = useRouter();
  const [v, setV] = useState({ name: "", email: "", tenantName: "", password: "" });
  const [showPwd, setShowPwd] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Errors>({});
  const [pending, setPending] = useState(false);

  const set = (k: Field) => (e: { target: { value: string } }) => {
    setV((s) => ({ ...s, [k]: e.target.value }));
    setErr((s) => ({ ...s, [k]: undefined, form: undefined }));
  };

  function validate(): Errors {
    const e: Errors = {};
    if (v.name.trim().length < 2) e.name = t("signup.errors.name");
    if (!EMAIL_RE.test(v.email.trim())) e.email = t("errors.email");
    if (v.tenantName.trim().length < 2) e.tenantName = t("signup.errors.org");
    if (v.password.length < MIN_PASSWORD) e.password = t("signup.errors.password", { min: MIN_PASSWORD });
    return e;
  }

  async function onSubmit(ev: FormEvent) {
    ev.preventDefault();
    const e = validate();
    setErr(e);
    if (Object.keys(e).length) {
      document.getElementById(Object.keys(e)[0])?.focus();
      return;
    }
    setBusy(true);
    try {
      const r = await authAdapter.signUp({ name: v.name.trim(), email: v.email.trim(), tenantName: v.tenantName.trim(), password: v.password, locale });
      if (r.status === "pending") { setPending(true); setBusy(false); return; }
      router.replace("/");
    } catch (x) {
      const code = x instanceof AuthError ? x.code : "network";
      if (code === "email_taken") setErr({ email: t("signup.errors.emailTaken") });
      else if (code === "rate_limited") setErr({ form: t("errors.rateLimited", { seconds: (x as AuthError).details.retryAfterSeconds ?? 60 }) });
      else if (code === "signup_closed") setErr({ form: t("signup.errors.closed") })
      else if (code === "validation_failed") setErr({ form: t("signup.errors.invalid") });
      else setErr({ form: t("errors.generic") });
      setBusy(false);
    }
  }

  const hint = (k: Field | "form") =>
    err[k] ? <div className={`${css.hint} ${css.err}`} role="alert" id={`${k}-err`}>{err[k]}</div> : null;
  const input = (k: Exclude<Field, "password">, type: string, autoComplete: string, placeholder?: string) => (
    <div className={css.field}>
      <label htmlFor={k}>{t(`signup.${k}`)}</label>
      <input
        id={k} type={type} autoComplete={autoComplete} value={v[k]} onChange={set(k)} placeholder={placeholder}
        aria-invalid={!!err[k]} aria-describedby={err[k] ? `${k}-err` : undefined}
      />
      {hint(k)}
    </div>
  );

  const pwdOk = v.password.length >= MIN_PASSWORD;

  if (pending)
    return (
      <section className={css.view}>
        <h2>{t("signup.pendingTitle")}</h2>
        <p className={css.lead}>{t("signup.pendingLead", { org: v.tenantName.trim(), email: v.email.trim() })}</p>
        <Link className={`${css.btn} ${css.pri}`} href="/login">{t("signup.signIn")}</Link>
      </section>
    );

  return (
    <section className={css.view}>
      <Link className={css.back} href="/login">← {t("sso.back")}</Link>
      <h2>{t("signup.title")}</h2>
      <p className={css.lead}>{t("signup.lead")}</p>
      <form onSubmit={onSubmit} noValidate>
        {input("name", "text", "name")}
        {input("email", "email", "email", t("login.emailPlaceholder"))}
        {input("tenantName", "text", "organization")}
        <div className={css.field}>
          <label htmlFor="password">{t("login.password")}</label>
          <div className={css.input}>
            <input
              id="password" type={showPwd ? "text" : "password"} autoComplete="new-password" value={v.password} onChange={set("password")}
              aria-invalid={!!err.password} aria-describedby="password-help"
            />
            <button type="button" className={css.eye} aria-pressed={showPwd} aria-label={t(showPwd ? "login.hidePassword" : "login.showPassword")} onClick={() => setShowPwd((s) => !s)}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></svg>
            </button>
          </div>
          {err.password ? hint("password") : (
            <div className={`${css.hint} ${pwdOk ? css.ok : ""}`} id="password-help">
              {t("signup.passwordHelp", { min: MIN_PASSWORD, count: v.password.length })}
            </div>
          )}
        </div>
        {hint("form")}
        <button className={`${css.btn} ${css.pri}`} type="submit" disabled={busy} style={{ marginTop: 8 }}>
          {busy ? <><span className={css.spin} aria-hidden="true" />{t("signup.creating")}</> : <>{t("signup.submit")} <span aria-hidden="true">→</span></>}
        </button>
      </form>
      <p className={css.first}>
        {t("signup.haveAccount")} <Link href="/login">{t("signup.signIn")}</Link>
      </p>
    </section>
  );
}
