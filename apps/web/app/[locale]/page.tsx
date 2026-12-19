import { hasLocale } from "next-intl";
import { setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";
import { AppHome } from "@/components/app/AppHome";
import { routing } from "@/i18n/routing";

// Entry point after sign-in. The session lives in the browser for now, so the page
// is static and AppHome loads /me on the client (redirects to /login without a session).
export default async function Home({ params }: PageProps<"/[locale]">) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  return <AppHome />;
}
