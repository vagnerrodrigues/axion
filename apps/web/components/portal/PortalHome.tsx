"use client";

import { ChevronRight, CircleCheck, ClipboardList, Headset, LayoutGrid, Plus, Reply, Search, SearchX, X, type LucideIcon } from "lucide-react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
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
  // Uma lista só, na ordem do que importa: a sua vez, em andamento e os últimos encerrados.
  const visible = shown ? items!.filter((i) => i.bucket === shown)
    : BUCKETS.flatMap((b) => { const all = items?.filter((i) => i.bucket === b) ?? []; return b === "done" ? all.slice(0, DONE_PREVIEW) : all; });
  const total = shown ? visible.length : items?.length ?? 0;

  return (
    <>
      <div className="mb-4 flex items-center justify-between gap-3">
        <h1 className="flex min-w-0 items-baseline gap-2.5 text-xl font-semibold tracking-tight"><span className="whitespace-nowrap">{t("home.title")}</span>
          {company && <span className="hidden truncate text-sm font-normal tracking-normal text-ax-muted sm:inline">{company}</span>}</h1>
        <Link href="/portal/new" className={`${btn} inline-flex flex-none items-center gap-1.5`}><Plus className="size-4" aria-hidden />{t("nav.new")}</Link>
      </div>

      {/* Busca e filtros numa linha só: a lista tem que aparecer logo. */}
      <div className="mb-4 flex flex-col gap-2 md:flex-row md:items-center">
        <SearchBox value={q} onChange={setQ} />
        {!searching && !!items?.length && (
          <div role="group" aria-label={t("home.filter")} className="flex flex-wrap gap-1.5">
            {BUCKETS.map((b) => <Chip key={b} bucket={b} n={count(b)} on={shown === b} onClick={() => setFilter(shown === b ? null : b)} />)}
          </div>
        )}
      </div>

      {searching ? <Results q={term} cases={cases} onClear={() => setQ("")} />
        : !items ? (failed ? <p role="alert" className="py-10 text-center text-sm text-ax-muted">{t("home.loadError")}</p>
          : <div aria-busy="true" className="space-y-3"><Skeleton className="h-20 w-full rounded-ax-xl" /><Skeleton className="h-40 w-full rounded-ax-xl" /></div>)
        : items.length === 0 ? <FirstTime />
        : (
          <>
            <List items={visible} />
            {visible.length < total && <button type="button" onClick={() => setFilter("done")} className="mt-3 text-sm text-ax-muted hover:text-ax-text">{t("home.seeAll", { n: count("done") })}</button>}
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
    <div role="search" className="relative min-w-0 flex-1">
      <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ax-muted" />
      <input ref={box} type="text" inputMode="search" enterKeyHint="search" autoComplete="off" maxLength={200} value={value} onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Escape") onChange(""); }} aria-label={t("label")} placeholder={t("placeholder")} aria-keyshortcuts="Control+K Meta+K"
        className="h-10 w-full truncate rounded-ax border border-ax-border bg-ax-surface pl-9 pr-16 text-base md:text-sm transition-colors duration-150 placeholder:text-ax-muted hover:border-ax-border-strong" />
      {value
        ? <button type="button" onClick={() => { onChange(""); box.current?.focus(); }} aria-label={t("clear")} className="absolute right-1 top-1/2 grid size-8 -translate-y-1/2 place-items-center rounded-full text-ax-muted hover:bg-ax-surface-2 hover:text-ax-text"><X aria-hidden className="size-4" /></button>
        : <kbd aria-hidden className="pointer-events-none absolute right-3 top-1/2 hidden -translate-y-1/2 rounded border border-ax-border px-1.5 text-[11px] text-ax-muted md:block">Ctrl K</kbd>}
    </div>
  );
}

function Chip({ bucket, n, on, onClick }: { bucket: Bucket; n: number; on: boolean; onClick: () => void }) {
  const t = useTranslations("portal.home.bucket");
  const calls = bucket === "waiting" && n > 0;
  return (
    <button type="button" aria-pressed={on} disabled={n === 0} onClick={onClick}
      className={`inline-flex h-9 flex-none items-center gap-1.5 whitespace-nowrap rounded-full border px-2 text-xs transition-colors duration-150 enabled:hover:text-ax-text disabled:opacity-50 sm:px-3 sm:text-sm ${
        on ? "border-ax-text bg-ax-surface-2 text-ax-text" : calls ? "border-ax-warning/50 text-ax-text" : "border-ax-border text-ax-muted"}`}>
      {t(bucket)}<span className={`font-semibold tabular-nums ${calls ? "text-ax-warning" : "text-ax-text"}`}>{n}</span>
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
  const who = m && (m.mine ? t("you") : m.authorType === "agent" ? t("assistant") : m.author?.split(" ")[0] ?? t("team"));
  const detail = found ? <Mark text={found} q={q} />
    : item.kind === "case" ? (item.row.process !== title && <Mark text={item.row.process} q={q} />)
    : m ? <>{who}: {m.body || t("file")}</> : t("noReply");
  return (
    <Link href={item.kind === "ticket" ? `/portal/tickets/${row.id}` : `/portal/requests/${row.id}`} className="group flex items-center gap-3 px-3 py-2.5 transition-colors duration-150 hover:bg-ax-surface-2 sm:px-4">
      <span aria-hidden className={`hidden size-8 flex-none place-items-center rounded-full sm:grid ${BUCKET_TONE[item.bucket]}`}><Icon className="size-4" /></span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className={`min-w-0 truncate text-[15px] ${unread ? "font-semibold" : "font-medium"}`}><Mark text={title} q={q} /></span>
          {unread && <span className="inline-flex flex-none items-center gap-1.5 text-xs font-medium text-ax-accent"><span aria-hidden className="size-2 rounded-full bg-ax-accent" /><span className="sr-only sm:not-sr-only">{t("unread")}</span></span>}
        </span>
        <span className={`block truncate text-[13px] ${unread ? "text-ax-text" : "text-ax-muted"}`}>
          <Mark text={t(item.kind === "ticket" ? "ticketNumber" : "caseNumber", { n: row.number })} q={q} />{detail && <> · {detail}</>}</span>
      </span>
      <span className="flex flex-none flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-4">
        <time dateTime={item.at} className="order-last text-xs text-ax-muted sm:order-none">{format.relativeTime(new Date(item.at), now)}</time>
        <StatusOf item={item} />
      </span>
      <ChevronRight aria-hidden className="hidden size-4 flex-none text-ax-subtle transition-transform duration-150 group-hover:translate-x-0.5 sm:block" />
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
