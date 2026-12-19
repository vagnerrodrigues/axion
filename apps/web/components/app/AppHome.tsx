"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { AxionMark } from "@/components/auth/AxionMark";
import { LocaleSwitcher } from "@/components/auth/LocaleSwitcher";
import { Link, useRouter } from "@/i18n/navigation";
import { AuthError, authAdapter, type Me } from "@/lib/auth/adapter";
import css from "./home.module.css";

const STEPS = ["mfa", "team", "client", "ticket"] as const;
const LINKS: Partial<Record<(typeof STEPS)[number], string>> = { client: "/clients", ticket: "/tickets" };

/** First screen after sign-in. Without a session it sends the person to /login. */
export function AppHome() {
  const t = useTranslations("app");
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [failed, setFailed] = useState<false | "error" | "busy">(false);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    let alive = true;
    authAdapter.me().then(
      (m) => {
        if (!alive) return;
        if (!m) router.replace("/login");
        else if (!m.tenant) router.replace("/login"); // signed in but no organization picked
        else setMe(m);
      },
      (e) => alive && setFailed(e instanceof AuthError && e.code === "rate_limited" ? "busy" : "error"),
    );
    return () => { alive = false; };
  }, [router]);

  async function signOut() {
    setLeaving(true);
    await authAdapter.signOut();
    router.replace("/login");
  }

  if (failed)
    return (
      <main className={css.center}>
        <p>{t(failed === "busy" ? "busyError" : "loadError")}</p>
        <button className={css.btn} type="button" onClick={() => location.reload()}>{t("retry")}</button>
      </main>
    );
  if (!me) return <main className={css.center} aria-busy="true"><span className={css.spin} aria-label={t("loading")} /></main>;

  const first = me.identity.name.split(" ")[0];
  const role = me.role ? t(`roles.${me.role}`) : "";

  return (
    <div className={css.app}>
      <header className={css.top}>
        <div className={css.brand}><AxionMark size={30} /><b>AXION</b></div>
        <div className={css.org} title={me.tenant!.name}>{me.tenant!.name}</div>
        <div className={css.right}>
          <Link className={css.ghost} href="/tickets">{t("goDesk")}</Link>
          <LocaleSwitcher />
          <button className={css.ghost} type="button" onClick={signOut} disabled={leaving}>{t("signOut")}</button>
        </div>
      </header>

      <main className={css.main}>
        <section className={css.hero}>
          <h1>{t("hello", { name: first })}</h1>
          <p>{t("lead", { org: me.tenant!.name, role })}</p>
        </section>

        <section aria-labelledby="steps">
          <h2 id="steps">{t("steps.title")}</h2>
          <ol className={css.steps}>
            {STEPS.map((s, i) => (
              <li key={s}>
                <span className={css.n}>{i + 1}</span>
                <div>
                  <b>{t(`steps.${s}.title`)}</b>
                  <p>{t(`steps.${s}.body`)}</p>
                </div>
                {LINKS[s] ? (
                  <Link className={css.go} href={LINKS[s]!}>{t("open")}</Link>
                ) : (
                  <span className={css.soon}>{t("soon")}</span>
                )}
              </li>
            ))}
          </ol>
        </section>

        <section className={css.account} aria-labelledby="acct">
          <h2 id="acct">{t("account.title")}</h2>
          <dl>
            <div><dt>{t("account.name")}</dt><dd>{me.identity.name}</dd></div>
            <div><dt>{t("account.email")}</dt><dd>{me.identity.email}</dd></div>
            <div><dt>{t("account.org")}</dt><dd>{me.tenant!.name}</dd></div>
            <div><dt>{t("account.role")}</dt><dd>{role}</dd></div>
          </dl>
        </section>
      </main>
    </div>
  );
}
