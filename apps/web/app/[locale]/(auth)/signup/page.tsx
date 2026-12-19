import type { Metadata } from "next";
import { hasLocale } from "next-intl";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";
import { SignupForm } from "@/components/auth/SignupForm";
import { LoginShell } from "@/components/auth/LoginShell";
import { routing } from "@/i18n/routing";

export async function generateMetadata({ params }: PageProps<"/[locale]/signup">): Promise<Metadata> {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) return {};
  const t = await getTranslations({ locale, namespace: "auth.signup.meta" });
  return { title: t("title"), description: t("description"), robots: { index: false } };
}

// Static per locale: first access creates the organization and its admin account.
export default async function SignupPage({ params }: PageProps<"/[locale]/signup">) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  return (
    <LoginShell>
      <SignupForm />
    </LoginShell>
  );
}
