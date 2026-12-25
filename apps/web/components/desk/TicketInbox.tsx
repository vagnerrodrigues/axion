"use client";

import { Check, Sparkles } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useSearchParams } from "next/navigation";
import { Link, useRouter } from "@/i18n/navigation";
import { api, ApiError, PRIORITIES, type Category, type Client, type Contact, type Contract, type Priority, type TicketRow, type TicketType } from "@/lib/desk/api";
import { inUse, pathTo } from "@/lib/desk/classification";
import { useMe } from "./AppShell";
import { categoryOf, ClassificationFields, UNCLASSIFIED } from "./ClassificationFields";
import { btn, card, Empty, ghostBtn, input, Page, PriorityBadge, SlaDue, StatusBadge } from "./ui";

const VIEWS = ["active", "mine", "unassigned", "triage", "all"] as const;
type View = (typeof VIEWS)[number];

function query(view: View, q: string, before?: string) {
  const p = new URLSearchParams();
  if (view === "active") p.set("status", "active");
  if (view === "mine") { p.set("status", "active"); p.set("assignee", "me"); }
  if (view === "unassigned") { p.set("status", "active"); p.set("assignee", "none"); }
  if (view === "triage") { p.set("status", "active"); p.set("ai", "pending"); }
  if (q.trim()) p.set("q", q.trim());
  if (before) p.set("before", before);
  return `tickets?${p}`;
}

export function TicketInbox() {
  const t = useTranslations("desk.tickets");
  const tt = useTranslations("desk.ticket.types");
  const format = useFormatter();
  // ?view= e ?q= abrem a fila já filtrada (links do painel e da busca global).
  const params = useSearchParams();
  const [view, setView] = useState<View>(() => (VIEWS as readonly string[]).includes(params.get("view") ?? "") ? params.get("view") as View : "active");
  const [q, setQ] = useState(() => params.get("q") ?? "");
  const [rows, setRows] = useState<TicketRow[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [creating, setCreating] = useState(false);
  const me = useMe();
  const seesReports = ["admin", "manager", "coordinator"].includes(me.role ?? "");

  const load = useCallback(async (append?: string) => {
    setError(false);
    try {
      const r = await api.get<{ items: TicketRow[]; nextBefore: string | null }>(query(view, q, append));
      setRows((cur) => (append && cur ? [...cur, ...r.items] : r.items));
      setNext(r.nextBefore);
    } catch { setError(true); }
  }, [view, q]);

  useEffect(() => { const id = setTimeout(() => void load(), q ? 250 : 0); return () => clearTimeout(id); }, [load, q]);

  return (
    <Page title={t("title")} actions={<>
      {seesReports && <Link href="/reports/status-time" className={ghostBtn}>{t("statusReport")}</Link>}
      <button className={btn} type="button" onClick={() => setCreating(true)}>{t("new")}</button>
    </>}>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div role="tablist" className="flex max-w-full gap-1 overflow-x-auto rounded-ax bg-ax-surface p-1">
          {VIEWS.map((v) => (
            <button key={v} role="tab" aria-selected={view === v} type="button" onClick={() => setView(v)}
              className={`flex-none rounded-ax-sm px-3 py-1.5 text-sm ${view === v ? "bg-ax-surface-2 font-medium" : "text-ax-muted hover:text-ax-text"}`}>
              {t(`views.${v}`)}
            </button>
          ))}
        </div>
        <input className={`${input} max-w-xs`} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("search")} aria-label={t("search")} />
      </div>

      {creating && <NewTicket onClose={() => setCreating(false)} />}

      {error ? <Empty>{t("loadError")} <button className="underline" type="button" onClick={() => load()}>{t("retry")}</button></Empty>
        : rows === null ? <Empty>{t("loading")}</Empty>
        : rows.length === 0 ? <Empty>{t(view === "triage" ? "emptyTriage" : "empty")}{" "}
          {q.trim() && view !== "all" && <button className="text-ax-accent underline" type="button" onClick={() => setView("all")}>{t("searchAll")}</button>}</Empty>
        : (
          <div className={`${card} overflow-hidden`}>
            <table className="w-full text-sm">
              <thead className="border-b border-ax-border text-left text-xs text-ax-muted">
                <tr>
                  <th className="px-4 py-2 font-medium">#</th>
                  <th className="px-4 py-2 font-medium">{t("cols.subject")}</th>
                  <th className="px-4 py-2 font-medium">{t("cols.priority")}</th>
                  <th className="px-4 py-2 font-medium">{t("cols.status")}</th>
                  <th className="px-4 py-2 font-medium">{t("cols.sla")}</th>
                  <th className="hidden px-4 py-2 font-medium md:table-cell">{t("cols.created")}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="border-b border-ax-border last:border-0 hover:bg-ax-surface-2">
                    <td className="px-4 py-3 text-ax-muted">{r.number}</td>
                    <td className="max-w-md truncate px-4 py-3"><Link href={`/tickets/${r.id}`} className="font-medium hover:text-ax-accent">{r.subject}</Link>
                      {r.clientName && <div className="truncate text-xs text-ax-muted">{r.clientName}{r.contactName && ` › ${r.contactName}`}</div>}
                      <div className="truncate text-xs text-ax-muted">{[r.typeName ?? tt(r.type as "incident"), r.categoryName].filter(Boolean).join(" · ")}</div>
                      {r.suggestion && <Suggestion row={r} onDone={load} />}</td>
                    <td className="px-4 py-3"><PriorityBadge p={r.priority} /></td>
                    <td className="px-4 py-3"><StatusBadge s={r.status} /></td>
                    <td className="px-4 py-3"><SlaDue t={r} /></td>
                    <td className="hidden px-4 py-3 text-xs text-ax-muted md:table-cell">{format.dateTime(new Date(r.createdAt), { dateStyle: "short", timeStyle: "short" })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      {next && <div className="mt-4 text-center"><button className={ghostBtn} type="button" onClick={() => load(next)}>{t("more")}</button></div>}
    </Page>
  );
}

/** Sugestão da triagem na própria linha: mostra só o que mudaria e aplica com um clique. */
function Suggestion({ row, onDone }: { row: TicketRow; onDone: () => Promise<void> }) {
  const t = useTranslations("desk.tickets.suggestion");
  const tp = useTranslations("desk.priority");
  const tt = useTranslations("desk.ticket.types");
  const me = useMe();
  const [state, setState] = useState<"idle" | "busy" | "error">("idle");
  const s = row.suggestion!;
  const parts = [
    s.category && s.category !== row.categoryName && s.category,
    s.priority !== row.priority && t("priority", { value: tp(s.priority) }),
    s.type !== row.type && tt(s.type as "incident"),
  ].filter(Boolean);
  async function apply() {
    setState("busy");
    try { await api.post(`ai/approvals/${s.approvalId}/approve`, {}); await onDone(); setState("idle"); } catch { setState("error"); }
  }
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
      <span className="inline-flex items-center gap-1.5 rounded-ax-sm border border-dashed border-ax-accent/45 px-1.5 py-0.5">
        <Sparkles aria-hidden className="size-3 text-ax-accent" />
        <span className="sr-only">{t("label")}</span>{parts.length ? parts.join(" · ") : t("same")}
      </span>
      {!me.support && (
        <button type="button" disabled={state === "busy"} onClick={apply} aria-label={t("applyTo", { n: row.number })}
          className="inline-flex items-center gap-1 rounded-ax-sm px-1.5 py-0.5 font-medium text-ax-accent hover:bg-ax-accent/10 disabled:opacity-50">
          <Check aria-hidden className="size-3" />{t("apply")}
        </button>
      )}
      {state === "error" && <span role="alert" className="text-ax-danger">{t("error")}</span>}
    </div>
  );
}

function NewTicket({ onClose }: { onClose: () => void }) {
  const t = useTranslations("desk.tickets.form");
  const tp = useTranslations("desk.priority");
  const router = useRouter();
  const [clients, setClients] = useState<Client[]>([]);
  const [contracts, setContracts] = useState<Contract[]>([]);
  const [clientId, setClientId] = useState("");
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [types, setTypes] = useState<TicketType[]>([]);
  const [cats, setCats] = useState<Category[]>([]);
  const [kind, setKind] = useState(UNCLASSIFIED);
  /** Escolhida pela pessoa; sem escolha, segue a prioridade padrão da categoria ou do serviço. */
  const [picked, setPicked] = useState<Priority | null>(null);
  const suggested = pathTo(cats, categoryOf(kind)).findLast((c) => c.defaultPriority)?.defaultPriority;
  const priority = picked ?? suggested ?? "medium";

  useEffect(() => {
    api.get<TicketType[]>("ticket-types").then((r) => setTypes(r.filter((x) => x.active)), () => {});
    api.get<Category[]>("categories").then((r) => setCats(inUse(r)), () => {});
  }, []);
  useEffect(() => { api.get<Client[]>("clients").then(setClients, () => {}); }, []);
  useEffect(() => {
    if (!clientId) return;
    api.get<Contract[]>(`contracts?clientId=${clientId}`).then((c) => setContracts(c.filter((x) => x.status === "active")), () => {});
    api.get<Contact[]>(`contacts?clientId=${clientId}`).then(setContacts, () => {});
  }, [clientId]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true); setError(null);
    try {
      const body = {
        subject: String(f.get("subject")), description: String(f.get("description") || "") || undefined,
        priority, typeId: kind.typeId || undefined, categoryId: categoryOf(kind), clientOrgId: clientId || undefined, contactId: String(f.get("contactId") || "") || undefined, contractId: String(f.get("contractId") || "") || undefined,
      };
      const created = await api.post<{ id: string }>("tickets", body);
      router.push(`/tickets/${created.id}`);
    } catch (err) {
      setError(err instanceof ApiError && err.code === "validation_failed" ? t("invalid")
        : err instanceof ApiError && err.code === "contact_client_mismatch" ? t("contactMismatch") : t("error"));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className={`${card} mb-6 grid gap-3 p-4 md:grid-cols-2`} aria-label={t("title")}>
      <h2 className="font-semibold md:col-span-2">{t("title")}</h2>
      <div className="empty:hidden md:col-span-2"><ClassificationFields options={{ types, categories: cats }} value={kind} onChange={setKind} /></div>
      <label className="grid gap-1 text-sm md:col-span-2">{t("subject")}<input className={input} name="subject" required maxLength={300} autoFocus /></label>
      <label className="grid gap-1 text-sm md:col-span-2">{t("description")}<textarea className={`${input} min-h-24`} name="description" /></label>
      <label className="grid gap-1 text-sm">{t("client")}
        <select className={input} value={clientId} onChange={(e) => { setContracts([]); setContacts([]); setClientId(e.target.value); }}>
          <option value="">{t("noClient")}</option>
          {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      <label className="grid gap-1 text-sm">{t("contact")}
        <select className={input} name="contactId" disabled={!contacts.length}>
          <option value="">{t("noContact")}</option>
          {contacts.map((c) => <option key={c.id} value={c.id}>{c.name}{c.jobTitle ? ` · ${c.jobTitle}` : ""}</option>)}
        </select>
      </label>
      <label className="grid gap-1 text-sm">{t("contract")}
        <select className={input} name="contractId" disabled={!contracts.length}>
          <option value="">{t("noContract")}</option>
          {contracts.map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}
        </select>
      </label>
      <label className="grid gap-1 text-sm">{t("priority")}
        <select className={input} value={priority} onChange={(e) => setPicked(e.target.value as Priority)}>
          {PRIORITIES.map((p) => <option key={p} value={p}>{tp(p)}</option>)}
        </select>
      </label>
      {error && <p role="alert" className="text-sm text-ax-danger md:col-span-2">{error}</p>}
      <div className="flex gap-2 md:col-span-2">
        <button className={btn} disabled={busy} type="submit">{t("submit")}</button>
        <button className={ghostBtn} type="button" onClick={onClose}>{t("cancel")}</button>
      </div>
    </form>
  );
}
