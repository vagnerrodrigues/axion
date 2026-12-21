"use client";

import { Bell, CalendarDays, CircleCheck, Flame, Hourglass, Sparkles, UserX, type LucideIcon } from "lucide-react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { Link } from "@/i18n/navigation";
import type { Cockpit } from "@/lib/desk/api";
import { CommandSearch } from "./CommandSearch";

/** Cabeçalho do painel: saudação, data, notificações e busca global, com linhas curvas discretas ao fundo. */
export function DashboardHeader({ name, data }: { name: string; data: Cockpit | null }) {
  const t = useTranslations("desk.cockpit");
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });

  return (
    <header className="relative mb-6 flex flex-wrap items-start justify-between gap-4">
      <HeaderArt />
      <div className="relative">
        <h1 className="text-[28px] font-semibold leading-tight tracking-tight sm:text-[32px]">{t("hello", { name })}</h1>
        <p className="mt-1 text-sm text-ax-muted">{t("subtitle")}</p>
      </div>
      <div className="relative flex items-center gap-2">
        <span className="hidden h-10 items-center gap-2 rounded-full border border-ax-border bg-ax-surface/80 px-4 text-sm text-ax-text/90 backdrop-blur sm:inline-flex">
          <CalendarDays aria-hidden className="size-4 text-ax-muted" />
          <time dateTime={now.toISOString().slice(0, 10)} className="first-letter:uppercase">
            {format.dateTime(now, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}
          </time>
        </span>
        <Notifications data={data} />
        <CommandSearch />
      </div>
    </header>
  );
}

/** Curvas abstratas em laranja, bem discretas, ancoradas no canto superior direito. */
function HeaderArt() {
  return (
    <svg aria-hidden className="pointer-events-none absolute -right-8 -top-10 h-[220px] w-[min(780px,90%)] opacity-90 [mask-image:linear-gradient(to_left,black_30%,transparent)]"
      viewBox="0 0 780 220" preserveAspectRatio="none" fill="none">
      <defs>
        <linearGradient id="ax-hdr" x1="0" x2="1" y1="0" y2="0">
          <stop offset="0" stopColor="var(--ax-accent)" stopOpacity="0" />
          <stop offset="0.6" stopColor="var(--ax-accent)" stopOpacity="0.65" />
          <stop offset="1" stopColor="var(--ax-accent-2)" stopOpacity="0.15" />
        </linearGradient>
      </defs>
      {Array.from({ length: 9 }, (_, i) => (
        <path key={i} d={`M0 ${200 - i * 6} C 220 ${190 - i * 10}, 360 ${40 + i * 7}, 560 ${70 + i * 4} S 760 ${-10 + i * 9}, 800 ${-30 + i * 8}`}
          stroke="url(#ax-hdr)" strokeWidth={i === 4 ? 1.6 : 0.8} opacity={1 - Math.abs(4 - i) * 0.16} />
      ))}
    </svg>
  );
}

interface Note { key: string; icon: LucideIcon; tone: string; text: string; href: string }

/** Alertas a partir dos dados reais do painel (SLA, sem responsável, aprovações da IA). */
function Notifications({ data }: { data: Cockpit | null }) {
  const t = useTranslations("desk.cockpit.notifications");
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    addEventListener("pointerdown", onDown);
    addEventListener("keydown", onKey);
    return () => { removeEventListener("pointerdown", onDown); removeEventListener("keydown", onKey); };
  }, [open]);

  const notes: Note[] = !data ? [] : ([
    data.tickets.breached > 0 && { key: "b", icon: Flame, tone: "text-ax-danger", text: t("breached", { n: data.tickets.breached }), href: "/tickets" },
    data.tickets.dueSoon > 0 && { key: "d", icon: Hourglass, tone: "text-ax-warning", text: t("dueSoon", { n: data.tickets.dueSoon }), href: "/tickets" },
    data.tickets.unassigned > 0 && { key: "u", icon: UserX, tone: "text-ax-muted", text: t("unassigned", { n: data.tickets.unassigned }), href: "/tickets?view=unassigned" },
    data.ai.pendingApprovals > 0 && { key: "a", icon: Sparkles, tone: "text-ax-accent", text: t("ai", { n: data.ai.pendingApprovals }), href: "/tickets?view=triage" },
  ].filter(Boolean) as Note[]);

  return (
    <div ref={box} className="relative">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="true"
        aria-label={notes.length ? t("labelN", { n: notes.length }) : t("label")}
        className="relative grid size-10 place-items-center rounded-full border border-ax-border bg-ax-surface/80 text-ax-muted backdrop-blur transition-colors duration-150 hover:border-ax-border-strong hover:text-ax-text">
        <Bell aria-hidden className="size-[18px]" />
        {notes.length > 0 && (
          <span className="absolute -right-0.5 -top-0.5 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-ax-accent px-1 text-[10px] font-bold text-ax-accent-contrast ring-2 ring-ax-bg">
            {notes.length}
          </span>
        )}
      </button>
      {open && (
        <div className="ax-enter absolute right-0 top-12 z-50 w-80 overflow-hidden rounded-ax-xl border border-ax-border bg-ax-surface shadow-ax-pop">
          <p className="border-b border-ax-border px-4 py-3 text-sm font-semibold">{t("title")}</p>
          {notes.length === 0 ? (
            <p className="flex items-center gap-2 px-4 py-6 text-sm text-ax-muted"><CircleCheck aria-hidden className="size-4 text-ax-success" />{t("empty")}</p>
          ) : (
            <ul className="p-1.5">
              {notes.map((n) => (
                <li key={n.key}>
                  <Link href={n.href} onClick={() => setOpen(false)} className="flex items-center gap-3 rounded-ax-sm px-3 py-2.5 text-sm hover:bg-ax-surface-2">
                    <n.icon aria-hidden className={`size-4 flex-none ${n.tone}`} />{n.text}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
