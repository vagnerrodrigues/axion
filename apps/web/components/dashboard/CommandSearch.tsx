"use client";

import { Building2, CornerDownLeft, FileText, Search, type LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { navFor } from "@/components/shell/Sidebar";
import { useRouter } from "@/i18n/navigation";
import { api, type Client, type TicketRow } from "@/lib/desk/api";
import { useMe } from "@/components/desk/AppShell";

interface Hit { key: string; group: "pages" | "tickets" | "clients"; label: string; hint?: string; href: string; icon: LucideIcon }

const OPEN = "axion:search";
/** Abre a busca global de qualquer botão da tela. */
export const openSearch = () => dispatchEvent(new Event(OPEN));

export function SearchButton() {
  const t = useTranslations("desk.search");
  return (
    <button type="button" onClick={openSearch} aria-label={t("open")} aria-keyshortcuts="Control+K Meta+K"
      className="inline-flex h-10 items-center gap-2 rounded-full border border-ax-border bg-ax-surface/80 px-3 text-sm text-ax-muted backdrop-blur transition-colors duration-150 hover:border-ax-border-strong hover:text-ax-text">
      <Search aria-hidden className="size-4" />
      <span className="hidden lg:inline">{t("placeholderShort")}</span>
      <kbd className="hidden rounded border border-ax-border px-1.5 text-[10px] font-medium text-ax-subtle lg:inline">⌘K</kbd>
    </button>
  );
}

/**
 * Busca global (Ctrl/⌘ K), montada uma vez na moldura da equipe: telas, chamados (busca de texto da API) e empresas.
 * Enter sem seleção abre a fila de chamados já filtrada pelo termo.
 */
export function CommandSearch() {
  const t = useTranslations("desk.search");
  const tn = useTranslations("desk.nav");
  const me = useMe();
  const router = useRouter();
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<{ q: string; tickets: TicketRow[]; clients: Client[] } | null>(null);
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const show = () => { opener.current = document.activeElement as HTMLElement | null; setOpen(true); };
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); show(); }
    };
    addEventListener("keydown", onKey);
    addEventListener(OPEN, show);
    return () => { removeEventListener("keydown", onKey); removeEventListener(OPEN, show); };
  }, []);

  useEffect(() => { if (open) input.current?.focus(); }, [open]);

  const term = q.trim();
  const long = term.length >= 2 || /\d/.test(term); // um dígito já é número de chamado
  useEffect(() => {
    if (!long) return;
    let alive = true;
    const id = setTimeout(() => {
      const enc = encodeURIComponent(term);
      void Promise.all([
        api.get<{ items: TicketRow[] }>(`tickets?q=${enc}&limit=5`).then((r) => r.items, () => []),
        api.get<Client[]>(`clients?q=${enc}`).then((r) => r.slice(0, 4), () => []),
      ]).then(([tickets, clients]) => alive && setFound({ q: term, tickets, clients }));
    }, 200);
    return () => { alive = false; clearTimeout(id); };
  }, [term, long]);

  const hits = useMemo<Hit[]>(() => {
    const lower = term.toLowerCase();
    const pages = navFor(me).flatMap((g) => g.items)
      .filter((i) => !lower || tn(i.key).toLowerCase().includes(lower))
      .map((i) => ({ key: `p${i.href}`, group: "pages" as const, label: tn(i.key), href: i.href, icon: i.icon }));
    const live = found && found.q === term && long ? found : null;
    return [
      ...(live?.tickets ?? []).map((r) => ({ key: `t${r.id}`, group: "tickets" as const, label: r.subject, hint: `#${r.number}${r.clientName ? ` · ${r.clientName}` : ""}`, href: `/tickets/${r.id}`, icon: FileText })),
      ...(live?.clients ?? []).map((c) => ({ key: `c${c.id}`, group: "clients" as const, label: c.name, hint: c.domain ?? undefined, href: `/clients/${c.id}`, icon: Building2 })),
      ...pages,
    ];
  }, [found, term, long, me, tn]);

  const close = () => { setOpen(false); setQ(""); setSel(0); opener.current?.focus(); };
  const go = (href: string) => { close(); router.push(href); };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") close();
    else if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(hits.length - 1, s + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
    else if (e.key === "Enter") {
      e.preventDefault();
      const h = hits[sel];
      if (h) go(h.href);
      else if (term) go(`/tickets?view=all&q=${encodeURIComponent(term)}`);
    }
  };

  let lastGroup = "";
  return (
    <>
      {open && (
        <div className="fixed inset-0 z-[60] flex items-start justify-center px-4 pt-[12vh]" role="dialog" aria-modal="true" aria-label={t("title")}>
          <button type="button" aria-label={t("close")} className="ax-enter absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={close} />
          <div className="ax-enter relative w-full max-w-xl overflow-hidden rounded-ax-xl border border-ax-border bg-ax-surface shadow-ax-pop">
            <div className="flex items-center gap-3 border-b border-ax-border px-4">
              <Search aria-hidden className="size-4 text-ax-muted" />
              <input ref={input} value={q} onChange={(e) => { setQ(e.target.value); setSel(0); }} onKeyDown={onKey}
                role="combobox" aria-expanded="true" aria-controls={listId} aria-activedescendant={hits[sel] ? `${listId}-${sel}` : undefined}
                placeholder={t("placeholder")} className="h-14 flex-1 bg-transparent text-[15px] outline-none! placeholder:text-ax-subtle" />
              <kbd className="rounded border border-ax-border px-1.5 text-[10px] text-ax-subtle">Esc</kbd>
            </div>
            <ul id={listId} role="listbox" className="max-h-[50vh] overflow-y-auto p-2">
              {hits.length === 0 && <li className="px-3 py-8 text-center text-sm text-ax-muted">{!long ? t("hint") : t("empty")}</li>}
              {hits.map((h, i) => {
                const header = h.group !== lastGroup ? (lastGroup = h.group) : null;
                return (
                  <li key={h.key} role="presentation">
                    {header && <p className="px-3 pb-1 pt-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ax-subtle">{t(`groups.${h.group}`)}</p>}
                    <div id={`${listId}-${i}`} role="option" aria-selected={sel === i} onPointerEnter={() => setSel(i)} onClick={() => go(h.href)}
                      className={`flex cursor-pointer items-center gap-3 rounded-ax-sm px-3 py-2 text-sm ${sel === i ? "bg-ax-surface-2" : ""}`}>
                      <h.icon aria-hidden className="size-4 flex-none text-ax-muted" />
                      <span className="min-w-0 flex-1 truncate">{h.label}</span>
                      {h.hint && <span className="truncate text-xs text-ax-subtle">{h.hint}</span>}
                      {sel === i && <CornerDownLeft aria-hidden className="size-3.5 text-ax-subtle" />}
                    </div>
                  </li>
                );
              })}
            </ul>
            {term && (
              <button type="button" onClick={() => go(`/tickets?view=all&q=${encodeURIComponent(term)}`)}
                className="flex w-full items-center gap-2 border-t border-ax-border px-4 py-3 text-left text-xs text-ax-muted hover:bg-ax-surface-2 hover:text-ax-text">
                <Search aria-hidden className="size-3.5" />{t("allTickets", { q: term })}
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
