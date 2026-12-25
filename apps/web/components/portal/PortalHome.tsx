"use client";

import { ChevronRight, CircleCheck, ClipboardList, Headset, LayoutGrid, Plus, Reply, Search, SearchX, X, type LucideIcon } from "lucide-react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMe } from "@/components/desk/AppShell";
import { btn, card, ghostBtn } from "@/components/desk/ui";
import { EmptyState, Skeleton } from "@/components/ui/primitives";
import { Link } from "@/i18n/navigation";
import { DATA_CHANGED } from "@/lib/assistant/api";
import { api, type Status } from "@/lib/desk/api";
import type { CaseRow, OpenProcess } from "@/lib/requests";
import { highlight, matchesAll, searchWords } from "@/lib/search";
import { BUCKET_TONE, caseBucket, PortalCaseStatus, PortalStatus, ticketBucket, type Bucket } from "./status";

interface HomeTicket {
  id: string; number: number; subject: string; status: Status; updatedAt: string; unread: boolean; match: string | null;
  lastMessage: { body: string; createdAt: string; mine: boolean; author: string | null; authorType: string } | null;
}
/** Chamado ou solicitação (processo): para quem pediu, é tudo "o que eu pedi". */
type Item = { id: string; at: string; bucket: Bucket } & ({ kind: "ticket"; row: HomeTicket } | { kind: "case"; row: CaseRow });
interface Service { id: string; name: string; description: string | null; href: string }

const BUCKETS: Bucket[] = ["waiting", "active", "done"];
const ICON: Record<Bucket, LucideIcon> = { waiting: Reply, active: Headset, done: CircleCheck };
/** Encerrados mostrados antes do "ver todos". */
const DONE_PREVIEW = 5;

const toItems = (tickets: HomeTicket[], cases: CaseRow[]): Item[] => [
  ...tickets.map((row): Item => ({ kind: "ticket", id: row.id, at: row.updatedAt, bucket: ticketBucket(row.status), row })),
  ...cases.map((row): Item => ({ kind: "case", id: row.id, at: row.finishedAt ?? row.startedAt, bucket: caseBucket(row.status), row })),
].sort((a, b) => b.at.localeCompare(a.at));

/** Início do portal: buscar, ver o que espera resposta e acompanhar o resto (ADR-034). */
export function PortalHome() {
  const t = useTranslations("portal");
  const me = useMe();
  const params = useSearchParams();
  const [tickets, setTickets] = useState<HomeTicket[] | null>(null);
  const [cases, setCases] = useState<CaseRow[]>([]);
  const [company, setCompany] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState<Bucket | null>(null);
  const [q, setQ] = useState(() => params.get("q") ?? "");
  const term = q.trim();
  const searching = searchWords(term).length > 0;

  useEffect(() => {
    let a = true;
    const load = () => {
      api.get<HomeTicket[]>("portal/tickets").then((r) => { if (a) { setTickets(r); setFailed(false); } }, () => a && setFailed(true));
      api.get<CaseRow[]>("portal/cases").then((r) => a && setCases(r), () => {});
    };
    load();
    addEventListener(DATA_CHANGED, load);
    api.get<{ contact: { clientName: string } | null }>("portal/me").then((r) => a && setCompany(r.contact?.clientName ?? null), () => {});
    // A resposta da equipe aparece sem recarregar.
    const timer = setInterval(() => { if (document.visibilityState === "visible") load(); }, 30_000);
    return () => { a = false; clearInterval(timer); removeEventListener(DATA_CHANGED, load); };
  }, []);

  // O termo fica no endereço: voltar de um chamado traz a busca de volta.
  useEffect(() => {
    const url = new URL(location.href);
    if (term) url.searchParams.set("q", term); else url.searchParams.delete("q");
    if (url.href !== location.href) history.replaceState(null, "", url);
  }, [term]);

  const items = useMemo(() => tickets && toItems(tickets, cases), [tickets, cases]);
  const count = (b: Bucket) => items?.filter((i) => i.bucket === b).length ?? 0;
  const shown = filter && count(filter) > 0 ? filter : null;

  return (
    <>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight sm:text-[28px]">{t("home.hello", { name: me.identity.name.split(" ")[0]! })}</h1>
          <p className="mt-1 text-sm text-ax-muted">{company ? t("home.leadCompany", { name: company }) : t("home.lead")}</p>
        </div>
        <Link href="/portal/new" className={`${btn} inline-flex h-11 w-full items-center justify-center gap-2 px-4 font-semibold sm:w-auto`}><Plus className="size-4" aria-hidden />{t("nav.new")}</Link>
      </div>

      <SearchBox value={q} onChange={setQ} />

      {searching ? <Results q={term} cases={cases} onClear={() => setQ("")} />
        : !items ? (failed ? <p role="alert" className="py-10 text-center text-sm text-ax-muted">{t("home.loadError")}</p>
          : <div aria-busy="true" className="space-y-3"><Skeleton className="h-20 w-full rounded-ax-xl" /><Skeleton className="h-40 w-full rounded-ax-xl" /></div>)
        : items.length === 0 ? <FirstTime />
        : (
          <>
            <div role="group" aria-label={t("home.filter")} className="mb-8 grid grid-cols-3 gap-2 sm:gap-3">
              {BUCKETS.map((b) => <Tile key={b} bucket={b} n={count(b)} on={shown === b} onClick={() => setFilter(shown === b ? null : b)} />)}
            </div>
            <div className="space-y-8">
              {BUCKETS.filter((b) => (shown ? b === shown : count(b) > 0)).map((b) => {
                const all = items.filter((i) => i.bucket === b);
                const list = b === "done" && !shown ? all.slice(0, DONE_PREVIEW) : all;
                return (
                  <section key={b} aria-label={t(`home.bucket.${b}`)}>
                    <h2 className="mb-2.5 text-sm font-semibold">{t(`home.bucket.${b}`)}
                      {b === "waiting" && <span className="ml-2 font-normal text-ax-muted">{t("home.waitingHint")}</span>}</h2>
                    <List items={list} />
                    {list.length < all.length && <button type="button" onClick={() => setFilter("done")} className="mt-3 text-sm text-ax-muted hover:text-ax-text">{t("home.seeAll", { n: all.length })}</button>}
                  </section>
                );
              })}
            </div>
          </>
        )}
    </>
  );
}

function SearchBox({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const t = useTranslations("portal.search");
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName));
      if (((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") || (e.key === "/" && !typing)) { e.preventDefault(); box.current?.focus(); box.current?.select(); }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);
  return (
    <div role="search" className="relative mb-6">
      <Search aria-hidden className="pointer-events-none absolute left-4 top-1/2 size-5 -translate-y-1/2 text-ax-muted" />
      <input ref={box} type="text" inputMode="search" enterKeyHint="search" autoComplete="off" maxLength={200} value={value} onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Escape") onChange(""); }} aria-label={t("label")} placeholder={t("placeholder")} aria-keyshortcuts="Control+K Meta+K"
        className="h-14 w-full truncate rounded-ax-xl border border-ax-border bg-ax-surface pl-12 pr-14 text-base shadow-ax-card transition-colors duration-150 placeholder:text-ax-muted hover:border-ax-border-strong" />
      {value
        ? <button type="button" onClick={() => { onChange(""); box.current?.focus(); }} aria-label={t("clear")} className="absolute right-3 top-1/2 grid size-9 -translate-y-1/2 place-items-center rounded-full text-ax-muted hover:bg-ax-surface-2 hover:text-ax-text"><X aria-hidden className="size-4" /></button>
        : <kbd aria-hidden className="pointer-events-none absolute right-4 top-1/2 hidden -translate-y-1/2 rounded border border-ax-border px-1.5 text-[11px] text-ax-muted md:block">Ctrl K</kbd>}
    </div>
  );
}

function Tile({ bucket, n, on, onClick }: { bucket: Bucket; n: number; on: boolean; onClick: () => void }) {
  const t = useTranslations("portal.home.bucket");
  const Icon = ICON[bucket];
  const calls = bucket === "waiting" && n > 0;
  return (
    <button type="button" aria-pressed={on} disabled={n === 0} onClick={onClick}
      className={`${card} flex flex-col items-start gap-2 p-3 text-left transition-colors duration-150 enabled:hover:bg-ax-surface-2 disabled:opacity-60 sm:flex-row sm:items-center sm:gap-4 sm:p-4 ${on ? "border-ax-text!" : calls ? "border-ax-warning/50!" : ""}`}>
      <span className={`hidden size-10 flex-none place-items-center rounded-full sm:grid ${n ? BUCKET_TONE[bucket] : "bg-ax-surface-3 text-ax-muted"}`}><Icon aria-hidden className="size-5" /></span>
      <span className="min-w-0"><span className={`block text-2xl font-semibold leading-none tabular-nums ${calls ? "text-ax-warning" : ""}`}>{n}</span>
        <span className="mt-1.5 block text-xs text-ax-muted sm:text-sm">{t(bucket)}</span></span>
    </button>
  );
}

const Mark = ({ text, q }: { text: string; q?: string }) => !q ? text : highlight(text, q).map((p, i) => p.hit
  ? <mark key={i} className="rounded-[3px] bg-ax-accent/25 text-inherit">{p.text}</mark> : <span key={i}>{p.text}</span>);

function List({ items, q }: { items: Item[]; q?: string }) {
  return <ul className={`${card} divide-y divide-ax-border overflow-hidden`}>{items.map((i) => <li key={`${i.kind}${i.id}`}><Row item={i} q={q} /></li>)}</ul>;
}

function Row({ item, q }: { item: Item; q?: string }) {
  const t = useTranslations("portal.home");
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const { row } = item;
  const Icon = item.kind === "case" && item.bucket !== "waiting" ? ClipboardList : ICON[item.bucket];
  const m = item.kind === "ticket" ? item.row.lastMessage : null;
  const unread = item.kind === "ticket" && item.row.unread;
  const title = item.kind === "ticket" ? item.row.subject : item.row.title;
  // Na busca, o trecho que casou vale mais que a última mensagem.
  const found = item.kind === "ticket" && q ? item.row.match : null;
  const who = m && (m.mine ? t("you") : m.authorType === "agent" ? t("assistant") : m.author ?? t("team"));
  const detail = found ? <Mark text={found} q={q} />
    : item.kind === "case" ? (item.row.process !== title && <Mark text={item.row.process} q={q} />)
    : m ? <>{who}: {m.body || t("file")}</> : t("noReply");
  return (
    <Link href={item.kind === "ticket" ? `/portal/tickets/${row.id}` : `/portal/requests/${row.id}`} className="group flex items-center gap-3 px-4 py-3.5 transition-colors duration-150 hover:bg-ax-surface-2 sm:gap-4">
      <span aria-hidden className={`hidden size-9 flex-none place-items-center rounded-full sm:grid ${BUCKET_TONE[item.bucket]}`}><Icon className="size-[18px]" /></span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className={`line-clamp-2 min-w-0 sm:line-clamp-1 ${unread ? "font-semibold" : "font-medium"}`}><Mark text={title} q={q} /></span>
          {unread && <span className="inline-flex flex-none items-center gap-1.5 text-xs font-medium text-ax-accent"><span aria-hidden className="size-2 rounded-full bg-ax-accent" /><span className="sr-only sm:not-sr-only">{t("unread")}</span></span>}
        </span>
        {detail && <span className={`mt-0.5 block truncate text-sm ${unread ? "text-ax-text" : "text-ax-muted"}`}>{detail}</span>}
        <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ax-muted">
          <span><Mark text={t(item.kind === "ticket" ? "ticketNumber" : "caseNumber", { n: row.number })} q={q} /></span><span aria-hidden>·</span>
          <time dateTime={item.at}>{format.relativeTime(new Date(item.at), now)}</time>
          <span className="sm:hidden"><StatusOf item={item} /></span>
        </span>
      </span>
      <span className="hidden sm:block"><StatusOf item={item} /></span>
      <ChevronRight aria-hidden className="size-4 flex-none text-ax-subtle transition-transform duration-150 group-hover:translate-x-0.5" />
    </Link>
  );
}
const StatusOf = ({ item }: { item: Item }) => item.kind === "ticket" ? <PortalStatus s={item.row.status} /> : <PortalCaseStatus s={item.row.status} />;

/** Resultado da busca: chamados pela API (vê também a conversa), solicitações e serviços já carregados. */
function Results({ q, cases, onClear }: { q: string; cases: CaseRow[]; onClear: () => void }) {
  const t = useTranslations("portal.search");
  const [found, setFound] = useState<{ q: string; rows: HomeTicket[]; failed?: boolean } | null>(null);
  const [services, setServices] = useState<Service[]>([]);
  useEffect(() => {
    let a = true;
    const id = setTimeout(() => {
      api.get<HomeTicket[]>(`portal/tickets?q=${encodeURIComponent(q)}`).then((rows) => a && setFound({ q, rows }), () => a && setFound({ q, rows: [], failed: true }));
    }, 200);
    return () => { a = false; clearTimeout(id); };
  }, [q]);
  useEffect(() => {
    let a = true;
    type Named = { id: string; name: string; description: string | null };
    Promise.all([api.get<OpenProcess[]>("portal/processes").catch(() => []), api.get<Named[]>("portal/catalog").catch(() => [])]).then(([p, c]) => a && setServices([
      ...p.map((x) => ({ ...x, href: `/portal/requests/new/${x.id}` })), ...c.map((x) => ({ ...x, href: `/portal/catalog?item=${x.id}` })),
    ]));
    return () => { a = false; };
  }, []);
  // Enquanto a próxima resposta não chega, o resultado anterior fica na tela, sem piscar.
  if (!found) return <div aria-busy="true"><Skeleton className="h-40 w-full rounded-ax-xl" /></div>;
  if (found.failed) return <p role="alert" className="py-10 text-center text-sm text-ax-muted">{t("error")}</p>;
  const shown = found.q;
  const exact = /^#?\s*(\d+)$/.exec(shown)?.[1];
  const hits = cases.filter((c) => shown.startsWith("#") && exact ? String(c.number) === exact : matchesAll(shown, String(c.number), c.title, c.process));
  const offers = services.filter((s) => matchesAll(shown, s.name, s.description)).slice(0, 4);
  const items = toItems(found.rows, hits);
  // O número exato vem primeiro.
  if (exact) items.sort((a, b) => Number(String(b.row.number) === exact) - Number(String(a.row.number) === exact));
  return (
    <div className="space-y-8" aria-busy={shown !== q}>
      <section aria-label={t("results")}>
        <p role="status" className="mb-2.5 text-sm text-ax-muted">{t("count", { n: items.length, q: shown })}</p>
        {items.length > 0 ? <List items={items} q={shown} /> : (
          <div className={`${card} px-4 pb-8`}>
            <EmptyState icon={SearchX} title={t("none")} body={t("noneBody")} />
            <div className="flex flex-wrap justify-center gap-2">
              <Link href={`/portal/new/manual?subject=${encodeURIComponent(shown)}`} className={`${btn} inline-flex min-w-0 items-center gap-1.5`}><Plus aria-hidden className="size-4 flex-none" /><span className="truncate">{t("openAbout", { q: shown.length > 40 ? `${shown.slice(0, 40)}…` : shown })}</span></Link>
              <button type="button" className={ghostBtn} onClick={onClear}>{t("clear")}</button>
            </div>
          </div>
        )}
      </section>
      {offers.length > 0 && (
        <section aria-label={t("services")}>
          <h2 className="mb-2.5 text-sm font-semibold">{t("services")}</h2>
          <ul className="grid gap-3 sm:grid-cols-2">
            {offers.map((s) => (
              <li key={s.id}><Link href={s.href} className={`${card} flex h-full items-center gap-3 p-4 hover:bg-ax-surface-2`}>
                <LayoutGrid aria-hidden className="size-5 flex-none text-ax-muted" />
                <span className="min-w-0 flex-1"><span className="block truncate font-medium"><Mark text={s.name} q={shown} /></span>
                  {s.description && <span className="block truncate text-sm text-ax-muted"><Mark text={s.description} q={shown} /></span>}</span>
                <ChevronRight aria-hidden className="size-4 flex-none text-ax-subtle" />
              </Link></li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function FirstTime() {
  const t = useTranslations("portal");
  return (
    <div className={`${card} px-4 pb-8`}>
      <EmptyState icon={Headset} title={t("home.empty")} body={t("home.emptyBody")} />
      <div className="flex flex-wrap justify-center gap-2">
        <Link href="/portal/new" className={btn}>{t("nav.new")}</Link>
        <Link href="/portal/catalog" className={ghostBtn}>{t("home.seeServices")}</Link>
      </div>
    </div>
  );
}
