import type { Metadata } from "next";
import { hasLocale } from "next-intl";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { PublicRequest } from "@/components/requests/Public";
import { routing } from "@/i18n/routing";

export async function generateMetadata({ params }: PageProps<"/[locale]/r/[key]">): Promise<Metadata> {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) return {};
  const t = await getTranslations({ locale, namespace: "requests.public" });
  // O endereço é um segredo: fora dos buscadores e sem ir junto quando a pessoa sai da página.
  return { title: t("requestTitle"), robots: { index: false }, referrer: "no-referrer" };
}

export default function Page() {
  return <Suspense fallback={<main className="min-h-dvh bg-ax-bg" aria-busy="true" />}><PublicRequest /></Suspense>;
}
