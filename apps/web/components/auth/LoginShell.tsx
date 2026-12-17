"use client";

import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";
import { useRef } from "react";
import { AxionMark } from "./AxionMark";
import { LocaleSwitcher } from "./LocaleSwitcher";
import { LoginForm } from "./LoginForm";
import css from "./login.module.css";

// WebGL is client-only; the stage shows its CSS glow until the scene loads.
const LoginScene = dynamic(() => import("./LoginScene"), { ssr: false });

export function LoginShell() {
  const t = useTranslations("auth");
  const stage = useRef<HTMLElement>(null);

  return (
    <div className={css.app}>
      <section ref={stage} className={css.stage} aria-label="AXION">
        <div className={`${css.shaft} ${css.shaftA}`} />
        <div className={`${css.shaft} ${css.shaftB}`} />
        <LoginScene trackRef={stage} />
        <div className={css.vignette} />
        <div className={css.brand}>
          <AxionMark />
          <b>AXION</b>
        </div>
        <div className={css.pitch}>
          <h1>{t("brand.tagline")}</h1>
          <p>{t("brand.sub")}</p>
          <small>{t("brand.platform")}</small>
        </div>
      </section>

      <main className={css.panel}>
        <header>
          <span className={css.stat}>{t("status")}</span>
          <LocaleSwitcher />
        </header>
        <div className={css.wrap}>
          <div className={css.card}>
            <LoginForm />
          </div>
        </div>
        <footer>
          <div>© AXION Platform</div>
          <div className={css.links}>
            <span>{t("footer.security")}</span>
            <span>{t("footer.privacy")}</span>
            <span>{t("footer.support")}</span>
          </div>
        </footer>
      </main>
    </div>
  );
}
