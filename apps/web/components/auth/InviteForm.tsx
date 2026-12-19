"use client";

import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState, type FormEvent } from "react";
import { Link, useRouter } from "@/i18n/navigation";
import { API_URL, setSessionToken } from "@/lib/auth/adapter";
import css from "./login.module.css";

const MIN_PASSWORD = 12; // mesma regra da API

interface Preview { tenantName: string; email: string; role: string; existingAccount: boolean }
type State = { kind: "loading" } | { kind: "invalid"; reason: "missing" | "expired" | "notFound" | "error" } | { kind: "ready"; token: string; inv: Preview };

/** Aceite de convite. O token vem no fragmento (#) da URL e só é enviado à API. */
export function InviteForm() {
  const t = useTranslations("auth");
  const locale = useLocale();
  const router = useRouter();
  const [state, setState] = useState<State>({ kind: "loading" });
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState<string | null>(null); // aparece quando a conta existente tem MFA
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const token = decodeURIComponent(location.hash.slice(1));
    const done = (s: State) => alive && setState(s);
    if (!token) { queueMicrotask(() => done({ kind: "invalid", reason: "missing" })); return () => { alive = false; }; }
    fetch(`${API_URL}/v1/auth/invitations/${encodeURIComponent(token)}`).then(async (r) => {
      if (r.ok) done({ kind: "ready", token, inv: await r.json() });
      else done({ kind: "invalid", reason: r.status === 410 ? "expired" : r.status === 404 ? "notFound" : "error" });
    }, () => done({ kind: "invalid", reason: "error" }));
    return () => { alive = false; };
  }, []);

  if (state.kind === "loading") return <section className={css.view}><p className={css.lead}>{t("invite.loading")}</p></section>;
  if (state.kind === "invalid")
    return (
      <section className={css.view}>
        <h2>{t("invite.invalidTitle")}</h2>
        <p className={css.lead}>{t(`invite.invalid.${state.reason}`)}</p>
        <Link className={`${css.btn} ${css.pri}`} href="/login">{t("invite.goLogin")}</Link>
      </section>
    );

  const { inv, token } = state;
  async function onSubmit(ev: FormEvent) {
    ev.preventDefault(); setErr(null);
    if (!inv.existingAccount && name.trim().length < 2) return setErr(t("signup.errors.name"));
    if (!inv.existingAccount && password.length < MIN_PASSWORD) return setErr(t("signup.errors.password", { min: MIN_PASSWORD }));
    setBusy(true);
    try {
      const r = await fetch(`${API_URL}/v1/auth/invitations/${encodeURIComponent(token)}/accept`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(inv.existingAccount ? { password, locale, ...(code ? { code: code.trim() } : {}) } : { name: name.trim(), password, locale }),
      });
      if (r.ok) {
        setSessionToken((await r.json()).token);
        history.replaceState(null, "", location.pathname); // tira o token da barra de endereço
        router.replace("/");
        return;
      }
      const body = (await r.json().catch(() => ({}))) as { code?: string };
      if (body.code === "mfa_required") { setCode(""); setBusy(false); return; }
      if (body.code === "invalid_code") { setErr(t("errors.code")); setBusy(false); return; }
      setErr(r.status === 401 ? t("invite.wrongPassword") : r.status === 410 ? t("invite.invalid.expired") : r.status === 429 ? t("invite.tooMany") : t("errors.generic"));
    } catch { setErr(t("errors.generic")); }
    setBusy(false);
  }

  return (
    <section className={css.view}>
      <h2>{t("invite.title", { org: inv.tenantName })}</h2>
      <p className={css.lead}>{t(inv.existingAccount ? "invite.leadExisting" : "invite.leadNew", { email: inv.email, role: t(`invite.roles.${inv.role as "admin"}`) })}</p>
      <form onSubmit={onSubmit} noValidate>
        {!inv.existingAccount && (
          <div className={css.field}>
            <label htmlFor="name">{t("signup.name")}</label>
            <input id="name" type="text" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
        )}
        <div className={css.field}>
          <label htmlFor="password">{t("login.password")}</label>
          <input id="password" type="password" autoComplete={inv.existingAccount ? "current-password" : "new-password"} value={password} onChange={(e) => setPassword(e.target.value)} aria-describedby="password-help" />
          {!inv.existingAccount && <div className={css.hint} id="password-help">{t("signup.passwordHelp", { min: MIN_PASSWORD, count: password.length })}</div>}
        </div>
        {code !== null && (
          <div className={css.field}>
            <label htmlFor="code">{t("invite.mfaCode")}</label>
            <input id="code" type="text" inputMode="numeric" autoComplete="one-time-code" autoFocus value={code} onChange={(e) => setCode(e.target.value)} />
          </div>
        )}
        {err && <div className={`${css.hint} ${css.err}`} role="alert">{err}</div>}
        <button className={`${css.btn} ${css.pri}`} type="submit" disabled={busy} style={{ marginTop: 8 }}>
          {busy ? <span className={css.spin} aria-hidden="true" /> : null}{t("invite.submit")}
        </button>
      </form>
    </section>
  );
}
