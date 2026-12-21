import type { Metadata } from "next";
import { hasLocale } from "next-intl";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { PublicStatus } from "@/components/ops/PublicStatus";
import { routing } from "@/i18n/routing";

export async function generateMetadata({ params }: PageProps<"/[locale]/status/[slug]">): Promise<Metadata> {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) return {};
  const t = await getTranslations({ locale, namespace: "ops.public" });
  return { title: t("metaTitle"), robots: { index: false } };
}

// Página pública (sem login) que a organização divulga aos clientes. O endereço é lido no navegador
// e os dados se atualizam sozinhos; o servidor entrega só a moldura estática.
export default function StatusPage() {
  return (
    <Suspense fallback={<main className="min-h-dvh bg-ax-bg" aria-busy="true" />}>
      <PublicStatus />
    </Suspense>
  );
}
