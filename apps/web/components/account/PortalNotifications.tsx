"use client";

import { useTranslations } from "next-intl";
import { card, ghostBtn } from "@/components/desk/ui";
import { NoticeItem, useNotices } from "@/components/shell/Notices";
import { Skeleton } from "@/components/ui/primitives";
import { Link, useRouter } from "@/i18n/navigation";
import type { Notice } from "@/lib/flow";

/** Os últimos avisos da pessoa e o caminho para as preferências. */
export function PortalNotifications() {
  const t = useTranslations("account.notifications");
  const tn = useTranslations("notices");
  const router = useRouter();
  const { data, markRead } = useNotices(true);
  function open(x: Notice) {
    if (!x.readAt) markRead([x.id]);
    if (x.link) router.push(x.link);
  }
  return (
    <>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">{t("history")}</h1>
        <div className="flex flex-wrap gap-2">
          {!!data?.unread && <button type="button" className={ghostBtn} onClick={() => markRead()}>{tn("readAll")}</button>}
          <Link href="/portal/settings#notifications" className={ghostBtn}>{t("preferences")}</Link>
        </div>
      </div>
      {!data ? <Skeleton className="h-40 w-full" />
        : !data.items.length ? <p className={`${card} p-6 text-sm text-ax-muted`}>{tn("empty")}</p>
        : <ul className={`${card} divide-y divide-ax-border p-1.5`}>{data.items.map((x) => <li key={x.id}><NoticeItem x={x} onOpen={() => open(x)} /></li>)}</ul>}
    </>
  );
}
