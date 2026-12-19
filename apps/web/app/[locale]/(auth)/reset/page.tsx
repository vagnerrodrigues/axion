import type { Metadata } from "next";
import { hasLocale } from "next-intl";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";
import { ResetForm } from "@/components/auth/ResetForm";
import { LoginShell } from "@/components/auth/LoginShell";
import { routing } from "@/i18n/routing";

export async function generateMetadata({ params }: PageProps<"/[locale]/reset">): Promise<Metadata> {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) return {};
  const t = await getTranslations({ locale, namespace: "auth.reset.meta" });
  return { title: t("title"), description: t("description"), robots: { index: false } };
}

// Static per locale: the token travels in the URL fragment, so it never reaches server logs.
export default async function ResetPage({ params }: PageProps<"/[locale]/reset">) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  return (
    <LoginShell>
      <ResetForm />
    </LoginShell>
  );
}
