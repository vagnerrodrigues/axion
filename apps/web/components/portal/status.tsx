"use client";

import { useTranslations } from "next-intl";
import type { Status } from "@/lib/desk/api";
import type { CaseStatus } from "@/lib/requests";

/** Os três baldes que interessam a quem pediu: é a minha vez, é a vez da equipe, acabou. */
export type Bucket = "waiting" | "active" | "done";
export const ticketBucket = (s: Status): Bucket => s === "pending_customer" ? "waiting" : ["resolved", "closed", "cancelled"].includes(s) ? "done" : "active";
export const caseBucket = (s: CaseStatus): Bucket => s === "waiting" ? "waiting" : s === "running" ? "active" : "done";

export const BUCKET_TONE: Record<Bucket, string> = {
  waiting: "bg-ax-warning/15 text-ax-warning", active: "bg-ax-info/15 text-ax-info", done: "bg-ax-success/12 text-ax-success",
};
const pill = "inline-flex flex-none whitespace-nowrap rounded-full px-3 py-1 text-xs font-medium ring-1 ring-inset ring-current/25";
const NEUTRAL = "bg-ax-surface-3 text-ax-muted";

/** Situação do chamado nas palavras de quem pediu ("Esperando você", não "Aguardando cliente"). */
export function PortalStatus({ s }: { s: Status }) {
  const t = useTranslations("portal.status");
  return <span className={`${pill} ${s === "cancelled" ? NEUTRAL : s === "new" ? "bg-ax-violet/15 text-ax-violet" : BUCKET_TONE[ticketBucket(s)]}`}>{t(s)}</span>;
}
export function PortalCaseStatus({ s }: { s: CaseStatus }) {
  const t = useTranslations("requests.status");
  return <span className={`${pill} ${s === "cancelled" ? NEUTRAL : BUCKET_TONE[caseBucket(s)]}`}>{t(s)}</span>;
}
