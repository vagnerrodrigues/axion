import type { Locale } from "next-intl";
import { redirect } from "@/i18n/navigation";

/** Endereço antigo das orientações: hoje elas são as regras da área Treinamento. */
export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  redirect({ href: "/ai/training/rules", locale: (await params).locale as Locale });
}
