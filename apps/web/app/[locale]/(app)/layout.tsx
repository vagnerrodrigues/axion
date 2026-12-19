import { Suspense } from "react";
import { AppShell } from "@/components/desk/AppShell";

// The shell reads the URL (usePathname/useParams), so it streams in after the static frame.
export default function AppLayout({ children }: LayoutProps<"/[locale]">) {
  return (
    <Suspense fallback={<main className="min-h-dvh bg-ax-bg" aria-busy="true" />}>
      <AppShell>{children}</AppShell>
    </Suspense>
  );
}
