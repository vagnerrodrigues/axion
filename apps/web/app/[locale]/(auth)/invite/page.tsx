import type { Metadata } from "next";
import { hasLocale } from "next-intl";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";
import { InviteForm } from "@/components/auth/InviteForm";
import { LoginShell } from "@/components/auth/LoginShell";
import { routing } from "@/i18n/routing";

export async function generateMetadata({ params }: PageProps<"/[locale]/invite">): Promise<Metadata> {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) return {};
  const t = await getTranslations({ locale, namespace: "auth.invite.meta" });
  return { title: t("title"), description: t("description"), robots: { index: false } };
}

// Static per locale: the token travels in the URL fragment, so it never reaches server logs.
export default async function InvitePage({ params }: PageProps<"/[locale]/invite">) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  return (
    <LoginShell>
      <InviteForm />
    </LoginShell>
  );
}
