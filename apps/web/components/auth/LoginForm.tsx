"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent } from "react";
import { Link, useRouter } from "@/i18n/navigation";
import { AuthError, authAdapter, type Tenant } from "@/lib/auth/adapter";
import css from "./login.module.css";

type View = "login" | "sso" | "mfa" | "tenant" | "forgot";
type Msg = { key: string; values?: Record<string, string | number>; tone?: "err" | "warn" } | null;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const DRAFT_KEY = "axion.login.draft"; // email only, never secrets; survives a locale switch
const AUTO_ENTER_MS = 2500;
const domainOf = (e: string) => e.split("@")[1]?.toLowerCase() ?? "";

const Arrow = () => <span aria-hidden="true">→</span>;
const Spinner = () => <span className={css.spin} aria-hidden="true" />;

/** Where to go after sign-in: ?next= when it is a same-site path, never an open redirect. */
function nextPath() {
  const n = new URLSearchParams(window.location.search).get("next");
  return n && n.startsWith("/") && !n.startsWith("//") ? n : "/";
}

export function LoginForm() {
  const t = useTranslations("auth");
  const format = useFormatter();
  const router = useRouter();

  const [view, setView] = useState<View>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPwd, setShowPwd] = useState(false);
  const [remember, setRemember] = useState(false);
  const [recovery, setRecovery] = useState<string | null>(null); // null = 6 dígitos; string = código de recuperação
  const [busy, setBusy] = useState<string | null>(null);
  const [emailMsg, setEmailMsg] = useState<Msg>(null);
  const [pwdMsg, setPwdMsg] = useState<Msg>(null);
  const [formMsg, setFormMsg] = useState<Msg>(null);
  const [ssoHit, setSsoHit] = useState<{ email: string; provider: string; url: string } | null>(null);
  const [lockedFor, setLockedFor] = useState(0);
  const [mfaToken, setMfaToken] = useState("");
  const [otp, setOtp] = useState<string[]>(Array(6).fill(""));
  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [pickMode, setPickMode] = useState(false);
  const [progress, setProgress] = useState(0);
  const [resetSent, setResetSent] = useState(false);
  const otpRefs = useRef<(HTMLInputElement | null)[]>([]);
  const firstField = useRef<HTMLInputElement | null>(null);

  /* restore / save the email draft */
  useEffect(() => {
    try {
      const d = sessionStorage.getItem(DRAFT_KEY);
      // one-time restore from sessionStorage after hydration (not available on the server)
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (d) setEmail((cur) => cur || d);
    } catch {}
  }, []);
  useEffect(() => {
    try {
      sessionStorage.setItem(DRAFT_KEY, email);
    } catch {}
  }, [email]);

  /* focus the first field of each view (mouse/keyboard devices only) */
  useEffect(() => {
    if (!window.matchMedia("(pointer: fine)").matches) return;
    const el = view === "mfa" ? otpRefs.current[0] : firstField.current;
    el?.focus();
  }, [view]);

  /* SSO discovery while typing (debounced) */
  useEffect(() => {
    if (!EMAIL_RE.test(email)) return;
    let alive = true;
    const id = setTimeout(async () => {
      try {
        const r = await authAdapter.discover(email);
        if (alive) setSsoHit(r.method === "sso" ? { email, provider: r.provider, url: r.ssoUrl } : null);
      } catch { /* discovery is best effort */ }
    }, 350);
    return () => { alive = false; clearTimeout(id); };
  }, [email]);

  /* rate-limit countdown */
  useEffect(() => {
    if (lockedFor <= 0) return;
    const id = setTimeout(() => setLockedFor((s) => s - 1), 1000);
    return () => clearTimeout(id);
  }, [lockedFor]);

  /* tenant auto-enter: open the most recently used org unless the user switches */
  useEffect(() => {
    if (view !== "tenant" || pickMode || !tenants[0]) return;
    const start = performance.now();
    let raf = 0;
    const tick = () => {
      const p = Math.min(1, (performance.now() - start) / AUTO_ENTER_MS);
      setProgress(p);
      if (p < 1) raf = requestAnimationFrame(tick);
      else void enterTenant(tenants[0]);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, pickMode, tenants]);

  // discovery result only counts for the email it was made for
  const sso = ssoHit && ssoHit.email === email ? ssoHit : null;

  // messages chosen at runtime (errors, hints): keys are checked by scripts/check-messages.mjs
  const tk = t as unknown as (key: string, values?: Record<string, string | number>) => string;
  const say = (m: Msg) => (m ? tk(m.key, m.values) : "");
  const go = (v: View) => { setFormMsg(null); setView(v); };

  function fail(err: unknown, target: (m: Msg) => void) {
    if (err instanceof AuthError) {
      if (err.code === "rate_limited") { setLockedFor(err.details.retryAfterSeconds ?? 30); return; }
      if (err.code === "invalid_credentials")
        return target(err.details.attemptsLeft != null
          ? { key: "errors.credentials", values: { left: err.details.attemptsLeft }, tone: "err" }
          : { key: "errors.credentialsPlain", tone: "err" });
      if (err.code === "invalid_code") return target({ key: "errors.code", tone: "err" });
      if (err.code === "tenant_pending") return target({ key: "errors.tenantPending", tone: "err" });
      if (err.code === "tenant_rejected") return target({ key: "errors.tenantRejected", tone: "err" });
      if (err.code === "trial_expired") return target({ key: "errors.trialExpired", tone: "err" });
      if (err.code === "no_tenant") return target({ key: "errors.noTenant", tone: "err" });
    }
    target({ key: "errors.generic", tone: "err" });
  }

  function handleResult(r: Awaited<ReturnType<typeof authAdapter.signInWithPassword>>) {
    if (r.status === "mfa_required") { setMfaToken(r.mfaToken); setOtp(Array(6).fill("")); go("mfa"); }
    else if (r.status === "select_tenant") { setTenants(r.tenants); setPickMode(false); setProgress(0); go("tenant"); }
    else router.replace(nextPath());
  }

  function redirectToSso(provider: string, url: string) {
    setBusy(`sso:${provider}`);
    // Real adapter: the IdP URL. The mock uses a hash so the demo stays on the page.
    if (!url.startsWith("#")) window.location.assign(url);
    else setTimeout(() => { setBusy(null); setTenants([]); router.replace(nextPath()); }, 1500);
  }

  async function onLogin(e: FormEvent) {
    e.preventDefault();
    if (!EMAIL_RE.test(email)) { setEmailMsg({ key: "errors.email", tone: "err" }); return; }
    if (sso) return redirectToSso(sso.provider, sso.url);
    if (lockedFor > 0) return;
    setBusy("login"); setPwdMsg(null);
    try { handleResult(await authAdapter.signInWithPassword(email, password, { remember })); }
    catch (err) { fail(err, setPwdMsg); }
    finally { setBusy(null); }
  }

  async function onSso(e: FormEvent) {
    e.preventDefault();
    if (!EMAIL_RE.test(email)) { setFormMsg({ key: "errors.email", tone: "err" }); return; }
    setBusy("sso-discover");
    try {
      const r = await authAdapter.discover(email);
      if (r.method === "sso") redirectToSso(r.provider, r.ssoUrl);
      else setFormMsg({ key: "errors.ssoNotFound", values: { domain: domainOf(email) }, tone: "err" });
    } catch (err) { fail(err, setFormMsg); }
    finally { setBusy((b) => (b === "sso-discover" ? null : b)); }
  }

  async function onMfa(e?: FormEvent, digits = otp) {
    e?.preventDefault();
    const code = recovery !== null ? recovery.trim() : digits.join("");
    if (recovery === null ? code.length < 6 : code.length < 10) { setFormMsg({ key: "errors.codeIncomplete", tone: "err" }); return; }
    setBusy("mfa"); setFormMsg(null);
    try { handleResult(await authAdapter.verifyMfa(mfaToken, code)); }
    catch (err) { fail(err, setFormMsg); if (recovery === null) { setOtp(Array(6).fill("")); otpRefs.current[0]?.focus(); } }
    finally { setBusy(null); }
  }

  async function enterTenant(tn: Tenant) {
    setBusy(`tenant:${tn.id}`);
    try { await authAdapter.selectTenant(tn.id); router.replace(nextPath()); }
    catch (err) { fail(err, setFormMsg); setBusy(null); }
  }

  async function onForgot(e: FormEvent) {
    e.preventDefault();
    if (!EMAIL_RE.test(email)) { setFormMsg({ key: "errors.email", tone: "err" }); return; }
    setBusy("forgot"); setFormMsg(null);
    try { await authAdapter.requestPasswordReset(email); } catch { /* same message either way */ }
    setResetSent(true); setBusy(null);
  }

  /* OTP input helpers */
  function setDigits(from: number, raw: string) {
    const d = raw.replace(/\D/g, "").slice(0, 6 - from).split("");
    const next = [...otp];
    if (!d.length) next[from] = "";
    d.forEach((c, k) => (next[from + k] = c));
    setOtp(next);
    const focus = Math.min(from + Math.max(d.length, 0), 5);
    if (d.length) otpRefs.current[focus]?.focus();
    if (next.every(Boolean)) void onMfa(undefined, next);
  }
  const onOtpKey = (i: number) => (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Backspace" && !otp[i] && i) otpRefs.current[i - 1]?.focus();
  };
  const onOtpPaste = (i: number) => (e: ClipboardEvent<HTMLInputElement>) => {
    e.preventDefault();
    setDigits(i, e.clipboardData.getData("text"));
  };

  const hint = (m: Msg) =>
    m ? <div className={`${css.hint} ${m.tone ? css[m.tone] : ""}`} role={m.tone === "err" ? "alert" : undefined}>{say(m)}</div> : null;
  const initials = (n: string) => n.split(" ").slice(0, 2).map((w) => w[0]).join("");
  const lastAccess = (tn: Tenant) => (tn.lastAccessAt ? format.relativeTime(new Date(tn.lastAccessAt), { now: new Date() }) : "");
  const metaLine = (tn: Tenant) => [tn.role, lastAccess(tn)].filter(Boolean).join(" · ");
  const back = (to: View = "login") => (
    <button className={css.back} type="button" onClick={() => go(to)}>← {t("sso.back")}</button>
  );

  /* ---------------- views ---------------- */

  if (view === "sso")
    return (
      <section className={css.view}>
        {back()}
        <h2>{t("sso.title")}</h2>
        <p className={css.lead}>{t("sso.lead")}</p>
        <form onSubmit={onSso} noValidate>
          <div className={css.field}>
            <label htmlFor="ssoEmail">{t("login.email")}</label>
            <input ref={firstField} id="ssoEmail" type="email" autoComplete="username" placeholder={t("login.emailPlaceholder")} value={email} onChange={(e) => { setEmail(e.target.value); setFormMsg(null); }} />
            {hint(formMsg)}
          </div>
          <button className={`${css.btn} ${css.pri}`} type="submit" disabled={!!busy}>
            {busy?.startsWith("sso") ? <><Spinner />{busy.startsWith("sso:") ? t("login.redirecting", { provider: busy.slice(4) }) : t("sso.submit")}</> : <>{t("sso.submit")} <Arrow /></>}
          </button>
        </form>
        <div className={css.secure}>{t("sso.protocols")}</div>
      </section>
    );

  if (view === "mfa")
    return (
      <section className={css.view}>
        {back()}
        <h2>{t("mfa.title")}</h2>
        <p className={css.lead}>{t("mfa.lead", { email })}</p>
        <form onSubmit={onMfa} noValidate>
          {recovery === null ? (
            <div className={css.otp}>
              {otp.map((v, i) => (
                <input
                  key={i}
                  ref={(el) => { otpRefs.current[i] = el; }}
                  type="text"
                  inputMode="numeric"
                  autoComplete={i ? "off" : "one-time-code"}
                  maxLength={i ? 1 : 6}
                  aria-label={t("mfa.digit", { n: i + 1 })}
                  value={v}
                  onChange={(e) => setDigits(i, e.target.value)}
                  onKeyDown={onOtpKey(i)}
                  onPaste={onOtpPaste(i)}
                />
              ))}
            </div>
          ) : (
            <div className={css.field}>
              <label htmlFor="recovery">{t("mfa.recoveryLabel")}</label>
              <input id="recovery" type="text" autoComplete="off" autoFocus placeholder="xxxxx-xxxxx" value={recovery} onChange={(e) => setRecovery(e.target.value)} />
            </div>
          )}
          {hint(formMsg)}
          <button type="button" className={css.link} style={{ margin: "0 0 16px" }} onClick={() => { setRecovery((r) => (r === null ? "" : null)); setFormMsg(null); }}>
            {t(recovery === null ? "mfa.useRecovery" : "mfa.useApp")}
          </button>
          <button className={`${css.btn} ${css.pri}`} type="submit" disabled={busy === "mfa"}>
            {busy === "mfa" ? <><Spinner />{t("mfa.verifying")}</> : <>{t("mfa.submit")} <Arrow /></>}
          </button>
        </form>
      </section>
    );

  if (view === "tenant") {
    const first = tenants[0];
    const entering = busy?.startsWith("tenant:") ? tenants.find((x) => `tenant:${x.id}` === busy) : null;
    return (
      <section className={css.view}>
        <h2>{t(pickMode ? "tenant.pickTitle" : "tenant.autoTitle")}</h2>
        <p className={css.lead}>{pickMode ? t("tenant.pickLead") : t("tenant.autoLead", { count: tenants.length })}</p>
        {!pickMode && first && (
          <>
            <div className={css.auto} aria-live="polite">
              <div className={css.top}>
                <div className={css.av}>{initials(first.name)}</div>
                <div><b>{first.name}</b><span>{entering ? t("tenant.entering", { name: first.name }) : metaLine(first)}</span></div>
              </div>
              <div className={css.bar}><i style={{ width: `${progress * 100}%` }} /></div>
            </div>
            {tenants.length > 1 && (
              <button className={`${css.btn} ${css.sec}`} type="button" onClick={() => setPickMode(true)} disabled={!!entering}>
                {t("tenant.switch")}
              </button>
            )}
          </>
        )}
        {pickMode && (
          <div className={css.orgs}>
            {tenants.map((tn, i) => (
              <button key={tn.id} type="button" className={`${css.org} ${i === 0 ? css.sel : ""}`} onClick={() => enterTenant(tn)} disabled={!!busy}>
                <div className={css.av} data-i={i % 3}>{initials(tn.name)}</div>
                <div><b>{tn.name}</b><span>{entering?.id === tn.id ? t("tenant.entering", { name: tn.name }) : metaLine(tn)}</span></div>
              </button>
            ))}
          </div>
        )}
        {hint(formMsg)}
      </section>
    );
  }

  if (view === "forgot")
    return (
      <section className={css.view}>
        {back()}
        <h2>{t("forgot.title")}</h2>
        <p className={css.lead}>{t("forgot.lead")}</p>
        <form onSubmit={onForgot} noValidate>
          <div className={css.field}>
            <label htmlFor="fEmail">{t("login.email")}</label>
            <input ref={firstField} id="fEmail" type="email" autoComplete="username" placeholder={t("login.emailPlaceholder")} value={email} onChange={(e) => { setEmail(e.target.value); setFormMsg(null); }} />
            {hint(formMsg)}
          </div>
          <button className={`${css.btn} ${css.pri}`} type="submit" disabled={busy === "forgot"}>
            {busy === "forgot" ? <><Spinner />{t("forgot.sending")}</> : t("forgot.submit")}
          </button>
        </form>
        {resetSent && <div className={css.note} role="status">{t("forgot.sent")}</div>}
      </section>
    );

  /* login */
  const lockMsg: Msg = lockedFor > 0 ? { key: "errors.rateLimited", values: { seconds: lockedFor }, tone: "err" } : null;
  return (
    <section className={css.view}>
      <h2>{t("login.title")}</h2>
      <p className={css.lead}>{t("login.lead")}</p>
      <form onSubmit={onLogin} noValidate>
        <div className={css.field}>
          <label htmlFor="email">{t("login.email")}</label>
          <input
            ref={firstField} id="email" name="email" type="email" autoComplete="username" required
            placeholder={t("login.emailPlaceholder")} value={email} aria-invalid={emailMsg?.tone === "err"}
            onChange={(e) => { setEmail(e.target.value); setEmailMsg(null); }}
          />
          {hint(emailMsg)}
        </div>

        {sso ? (
          <div className={css.note}>{t("login.ssoNotice", { domain: domainOf(email), provider: sso.provider })}</div>
        ) : (
          <>
            <div className={css.field}>
              <label htmlFor="password">{t("login.password")}</label>
              <div className={css.input}>
                <input
                  id="password" name="password" type={showPwd ? "text" : "password"} autoComplete="current-password" required
                  placeholder={t("login.passwordPlaceholder")} value={password} aria-invalid={pwdMsg?.tone === "err"}
                  onChange={(e) => { setPassword(e.target.value); if (pwdMsg?.tone === "err") setPwdMsg(null); }}
                  onKeyUp={(e) => {
                    const caps = e.getModifierState?.("CapsLock");
                    if (caps) setPwdMsg({ key: "errors.capsLock", tone: "warn" });
                    else if (pwdMsg?.tone === "warn") setPwdMsg(null);
                  }}
                />
                <button type="button" className={css.eye} aria-pressed={showPwd} aria-label={t(showPwd ? "login.hidePassword" : "login.showPassword")} onClick={() => setShowPwd((s) => !s)}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></svg>
                </button>
              </div>
              {hint(lockMsg ?? pwdMsg)}
            </div>
            <div className={css.row}>
              <label className={css.chk}><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> {t("login.remember")}</label>
              <button type="button" className={css.link} onClick={() => { setResetSent(false); go("forgot"); }}>{t("login.forgot")}</button>
            </div>
          </>
        )}

        <button className={`${css.btn} ${css.pri}`} type="submit" disabled={!!busy || lockedFor > 0}>
          {busy === "login" ? <><Spinner />{t("login.signingIn")}</>
            : busy?.startsWith("sso:") ? <><Spinner />{t("login.redirecting", { provider: busy.slice(4) })}</>
            : <>{sso ? t("login.continueWith", { provider: sso.provider }) : t("login.submit")} <Arrow /></>}
        </button>
      </form>

      <div className={css.or}>{t("login.or")}</div>
      <button className={`${css.btn} ${css.sec}`} type="button" onClick={() => go("sso")}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M7 9h10M7 13h6" /></svg>
        {t("login.sso")}
      </button>
      <div className={css.secure}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><rect x="4" y="10" width="16" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></svg>
        {t("login.secure")}
      </div>
      <p className={css.first}>
        {t("login.firstAccess")} <Link href="/signup">{t("login.createOrg")}</Link>
      </p>
    </section>
  );
}
