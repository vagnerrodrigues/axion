"use client";

import type { ReactNode } from "react";
import { LocaleSwitcher } from "@/components/auth/LocaleSwitcher";
import { AxionLogo } from "@/components/shell/AxionLogo";

export function PublicFrame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mx-auto flex min-h-dvh max-w-3xl flex-col px-4 py-6">
      <header className="mb-6 flex items-center gap-4"><p className="min-w-0 flex-1 truncate font-semibold">{title}</p><LocaleSwitcher /></header>
      <main className="flex-1 space-y-4">{children}</main>
      <footer className="mt-6 flex justify-end opacity-70"><AxionLogo size={18} /></footer>
    </div>
  );
}
