"use client";

import { useLocale, useTranslations } from "next-intl";
import { useTransition } from "react";
import { usePathname, useRouter } from "@/i18n/navigation";
import { routing } from "@/i18n/routing";
import css from "./login.module.css";

const LABELS: Record<string, { short: string; name: string }> = {
  "pt-BR": { short: "PT", name: "Português" },
  en: { short: "EN", name: "English" },
  es: { short: "ES", name: "Español" },
};

export function LocaleSwitcher() {
  const t = useTranslations("auth");
  const locale = useLocale();
  const router = useRouter();
  const pathname = usePathname();
  const [pending, start] = useTransition();

  return (
    <div className={css.lang} role="group" aria-label={t("language")} aria-busy={pending}>
      {routing.locales.map((l) => (
        <button
          key={l}
          type="button"
          lang={l}
          title={LABELS[l]?.name}
          aria-pressed={l === locale}
          // replace keeps the form state: only the route segment changes
          onClick={() => start(() => router.replace(pathname, { locale: l, scroll: false }))}
        >
          {LABELS[l]?.short ?? l}
        </button>
      ))}
    </div>
  );
}
