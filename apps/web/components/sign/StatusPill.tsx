"use client";

import { useTranslations } from "next-intl";
import { STATUS_TONE, type SignStatus } from "@/lib/sign";

export function StatusPill({ status }: { status: SignStatus }) {
  const t = useTranslations("sign.status");
  return <span className={`whitespace-nowrap rounded px-2 py-0.5 text-xs font-medium ${STATUS_TONE[status]}`}>{t(status)}</span>;
}
