import type { Metadata } from "next";
import { hasLocale } from "next-intl";
import { getTranslations } from "next-intl/server";
import { PublicSurvey } from "@/components/surveys/PublicSurvey";
import { routing } from "@/i18n/routing";

export async function generateMetadata({ params }: PageProps<"/[locale]/survey">): Promise<Metadata> {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) return {};
  const t = await getTranslations({ locale, namespace: "surveys.public" });
  return { title: t("pageTitle"), robots: { index: false }, referrer: "no-referrer" };
}

export default function Page() {
  return <PublicSurvey />;
}
