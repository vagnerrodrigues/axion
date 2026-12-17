import { getTranslations, setRequestLocale } from "next-intl/server";
import { hasLocale } from "next-intl";
import { notFound } from "next/navigation";
import { Link } from "@/i18n/navigation";
import { routing } from "@/i18n/routing";

export default async function Home({ params }: PageProps<"/[locale]">) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  const t = await getTranslations("home");
  const c = await getTranslations("common");
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center gap-6 px-6">
      <p className="text-sm font-semibold tracking-[0.2em] text-ax-accent">AXION</p>
      <h1 className="text-4xl font-semibold">{c("tagline")}</h1>
      <p className="text-ax-muted">{t("foundation")}</p>
      <div className="flex gap-3">
        <Link href="/login" className="rounded-ax bg-ax-accent px-4 py-2 font-medium text-ax-accent-contrast">
          {t("signIn")}
        </Link>
      </div>
      <nav aria-label={c("language")} className="flex gap-3 text-sm text-ax-muted">
        {routing.locales.map((l) => (
          <Link key={l} href="/" locale={l} className={l === locale ? "text-ax-text underline" : "hover:text-ax-text"}>
            {c(`languages.${l}`)}
          </Link>
        ))}
      </nav>
    </main>
  );
}
