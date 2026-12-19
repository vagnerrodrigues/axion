"use client";

import { useFormatter, useNow, useTranslations } from "next-intl";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useMe } from "@/components/desk/AppShell";
import { btn, card, Empty, ghostBtn, input, Page } from "@/components/desk/ui";
import { Link, usePathname } from "@/i18n/navigation";
import { API_INIT, API_URL } from "@/lib/auth/adapter";
import { api, ApiError, type Contract } from "@/lib/desk/api";

// ---- Tipos da API /v1/business ----
interface LedgerRow {
  periodStart: string; periodEnd: string; status: "closed" | "open" | "current";
  includedHours: number | null; carriedIn: number; adjustmentHours: number; usedHours: number; totalHours: number;
  overageHours: number; carriedOut: number; balance: number | null; revenue: number; cost: number; currency: string; closedAt?: string;
}
interface HourBank {
  contractId: string; code: string; name: string; type: string; clientName: string; rollover: boolean;
  current: LedgerRow; available: number; usageRatio: number; alert: "ok" | "warning" | "exceeded"; pendingClose: number;
}
interface ClosingRow extends LedgerRow { contractId: string; code: string; name: string; type: string; clientName: string; externalRef: string | null }
interface Statement {
  contract: Contract & { clientName: string | null; rolloverHours: boolean };
  periods: LedgerRow[];
  adjustments: { id: string; effectiveOn: string; hours: string; reason: string; createdByName: string | null; createdAt: string }[];
}
interface Profit {
  range: { from: string; to: string };
  totals: { revenue: number; cost: number; margin: number; marginPct: number | null; hours: number; internalHours: number; uncostedHours: number };
  clients: { clientId: string; clientName: string; revenue: number; cost: number; margin: number; marginPct: number | null; hours: number; billableHours: number; effectiveRate: number | null; currency: string }[];
  people: { identityId: string; name: string; hours: number; billableHours: number; billablePct: number | null; cost: number }[];
}
interface CostRow { identityId: string; name: string; email: string; role: string; hourlyCost: string | null; updatedAt: string | null }

const TABS = [
  { href: "/business", key: "profitability" },
  { href: "/business/hours", key: "hours" },
  { href: "/business/closing", key: "closing" },
  { href: "/business/costs", key: "costs" },
] as const;

function Tabs() {
  const t = useTranslations("business.tabs");
  const pathname = usePathname();
  return (
    <nav className="-mt-2 mb-6 flex gap-1 overflow-x-auto border-b border-ax-border text-sm" aria-label={t("label")}>
      {TABS.map((x) => {
        const active = x.href === "/business" ? pathname === "/business" : pathname.startsWith(x.href) || (x.href === "/business/hours" && pathname.startsWith("/business/contracts"));
        return (
          <Link key={x.href} href={x.href} aria-current={active ? "page" : undefined}
            className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 ${active ? "border-ax-accent font-medium text-ax-text" : "border-transparent text-ax-muted hover:text-ax-text"}`}>
            {t(x.key)}
          </Link>
        );
      })}
    </nav>
  );
}

/** Moldura da área Business: só admin e gestor (a API também recusa os demais). */
function Shell({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  const t = useTranslations("business");
  const me = useMe();
  if (!["admin", "manager"].includes(me.role ?? "")) return <Page title={t("title")}><Empty>{t("forbidden")}</Empty></Page>;
  return <Page title={title} actions={actions}><Tabs />{children}</Page>;
}

const useMoney = () => {
  const format = useFormatter();
  return (v: number | null | undefined, currency = "BRL") => (v == null ? "—" : format.number(v, { style: "currency", currency }));
};
const useHours = () => {
  const format = useFormatter();
  return (v: number | null | undefined) => (v == null ? "—" : `${format.number(v, { maximumFractionDigits: 1 })} h`);
};
const useThisMonth = () => useNow({ updateInterval: 3_600_000 }).toISOString().slice(0, 7);
const tone = (v: number) => (v < 0 ? "text-ax-danger" : "text-ax-success");

function Kpi({ label, value, hint, className }: { label: string; value: string; hint?: string; className?: string }) {
  return (
    <div className={`${card} p-4`}>
      <div className="text-xs text-ax-muted">{label}</div>
      <div className={`mt-1 text-2xl font-semibold tabular-nums ${className ?? ""}`}>{value}</div>
      {hint && <div className="mt-1 text-xs text-ax-muted">{hint}</div>}
    </div>
  );
}

const KNOWN_ERRORS = ["period_closed", "period_not_ended", "already_closed", "not_latest_closed", "support_restricted", "forbidden_role"] as const;
/** Mensagem traduzida para o código de erro da API. */
function useErrorText() {
  const te = useTranslations("business.errors");
  return useCallback((e: unknown) => {
    const code = e instanceof ApiError ? e.code : "";
    return (KNOWN_ERRORS as readonly string[]).includes(code) ? te(code as (typeof KNOWN_ERRORS)[number]) : te("generic");
  }, [te]);
}

// ---- Rentabilidade ----
export function Profitability() {
  const t = useTranslations("business");
  const errorText = useErrorText();
  const money = useMoney(); const hours = useHours(); const format = useFormatter();
  const thisMonth = useThisMonth();
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const [data, setData] = useState<Profit | null>(null);
  const [error, setError] = useState<string | null>(null);
  const f = from ?? thisMonth, tt = to ?? thisMonth;

  useEffect(() => {
    let alive = true;
    api.get<Profit>(`business/profitability?from=${f}&to=${tt}`).then((d) => { if (alive) { setData(d); setError(null); } }, (e) => alive && setError(errorText(e)));
    return () => { alive = false; };
  }, [f, tt, errorText]);

  const pct = (v: number | null) => (v == null ? "—" : `${format.number(v, { maximumFractionDigits: 1 })}%`);
  return (
    <Shell title={t("title")}>
      <div className="mb-5 flex flex-wrap items-end gap-3 text-sm">
        <label className="grid gap-1">{t("from")}<input className={input} type="month" value={f} max={tt} onChange={(e) => e.target.value && setFrom(e.target.value)} /></label>
        <label className="grid gap-1">{t("to")}<input className={input} type="month" value={tt} min={f} onChange={(e) => e.target.value && setTo(e.target.value)} /></label>
      </div>
      {error ? <Empty>{error}</Empty> : !data ? <Empty>{t("loading")}</Empty> : <>
        <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Kpi label={t("revenue")} value={money(data.totals.revenue)} />
          <Kpi label={t("cost")} value={money(data.totals.cost)} hint={t("internalHours", { h: hours(data.totals.internalHours) })} />
          <Kpi label={t("margin")} value={money(data.totals.margin)} className={tone(data.totals.margin)} hint={pct(data.totals.marginPct)} />
          <Kpi label={t("hoursLogged")} value={hours(data.totals.hours)} />
        </div>
        {data.totals.uncostedHours > 0 && (
          <p role="status" className="mb-6 rounded-ax border border-ax-warning/40 bg-ax-warning/10 px-4 py-2 text-sm">
            {t("uncosted", { h: hours(data.totals.uncostedHours) })} <Link href="/business/costs" className="underline">{t("tabs.costs")}</Link>
          </p>
        )}
        <h2 className="mb-3 font-semibold">{t("byClient")}</h2>
        {data.clients.length === 0 ? <Empty>{t("noData")}</Empty> : (
          <div className={`${card} mb-8 overflow-x-auto`}>
            <table className="w-full text-sm">
              <thead className="border-b border-ax-border text-left text-xs text-ax-muted">
                <tr>
                  <th className="px-4 py-2 font-medium">{t("client")}</th>
                  <th className="px-4 py-2 text-right font-medium">{t("revenue")}</th>
                  <th className="px-4 py-2 text-right font-medium">{t("cost")}</th>
                  <th className="px-4 py-2 text-right font-medium">{t("margin")}</th>
                  <th className="px-4 py-2 text-right font-medium">%</th>
                  <th className="hidden px-4 py-2 text-right font-medium md:table-cell">{t("billableHours")}</th>
                  <th className="hidden px-4 py-2 text-right font-medium md:table-cell">{t("effectiveRate")}</th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {data.clients.map((c) => (
                  <tr key={c.clientId} className="border-b border-ax-border last:border-0">
                    <td className="px-4 py-3"><Link href={`/clients/${c.clientId}`} className="font-medium hover:text-ax-accent">{c.clientName}</Link></td>
                    <td className="px-4 py-3 text-right">{money(c.revenue, c.currency)}</td>
                    <td className="px-4 py-3 text-right">{money(c.cost, c.currency)}</td>
                    <td className={`px-4 py-3 text-right font-medium ${tone(c.margin)}`}>{money(c.margin, c.currency)}</td>
                    <td className={`px-4 py-3 text-right ${c.marginPct != null ? tone(c.marginPct) : "text-ax-muted"}`}>{pct(c.marginPct)}</td>
                    <td className="hidden px-4 py-3 text-right md:table-cell">{hours(c.billableHours)}</td>
                    <td className="hidden px-4 py-3 text-right md:table-cell">{c.effectiveRate == null ? "—" : money(c.effectiveRate, c.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <h2 className="mb-3 font-semibold">{t("byPerson")}</h2>
        {data.people.length === 0 ? <Empty>{t("noData")}</Empty> : (
          <div className={`${card} overflow-x-auto`}>
            <table className="w-full text-sm">
              <thead className="border-b border-ax-border text-left text-xs text-ax-muted">
                <tr>
                  <th className="px-4 py-2 font-medium">{t("person")}</th>
                  <th className="px-4 py-2 text-right font-medium">{t("hoursLogged")}</th>
                  <th className="px-4 py-2 text-right font-medium">{t("billableHours")}</th>
                  <th className="px-4 py-2 text-right font-medium">{t("billablePct")}</th>
                  <th className="px-4 py-2 text-right font-medium">{t("cost")}</th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {data.people.map((p) => (
                  <tr key={p.identityId} className="border-b border-ax-border last:border-0">
                    <td className="px-4 py-3">{p.name}</td>
                    <td className="px-4 py-3 text-right">{hours(p.hours)}</td>
                    <td className="px-4 py-3 text-right">{hours(p.billableHours)}</td>
                    <td className="px-4 py-3 text-right">{pct(p.billablePct)}</td>
                    <td className="px-4 py-3 text-right">{money(p.cost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </>}
    </Shell>
  );
}

function UsageBar({ ratio, alert }: { ratio: number; alert: HourBank["alert"] }) {
  const color = alert === "exceeded" ? "bg-ax-danger" : alert === "warning" ? "bg-ax-warning" : "bg-ax-success";
  return (
    <div className="h-2 w-full overflow-hidden rounded bg-ax-surface-2" role="progressbar" aria-valuenow={Math.round(ratio * 100)} aria-valuemin={0} aria-valuemax={100}>
      <div className={`h-full ${color}`} style={{ width: `${Math.min(100, ratio * 100)}%` }} />
    </div>
  );
}

// ---- Banco de horas ----
export function HourBanks() {
  const t = useTranslations("business");
  const errorText = useErrorText();
  const hours = useHours(); const format = useFormatter();
  const [rows, setRows] = useState<HourBank[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    api.get<HourBank[]>("business/hour-banks").then((r) => alive && setRows(r), (e) => alive && setError(errorText(e)));
    return () => { alive = false; };
  }, [errorText]);
  const day = (d: string) => format.dateTime(new Date(`${d}T12:00:00Z`), { day: "2-digit", month: "short" });

  return (
    <Shell title={t("title")}>
      <p className="mb-5 max-w-3xl text-sm text-ax-muted">{t("hoursLead")}</p>
      {error ? <Empty>{error}</Empty> : rows === null ? <Empty>{t("loading")}</Empty> : rows.length === 0 ? <Empty>{t("noBanks")}</Empty> : (
        <div className="grid gap-4 lg:grid-cols-2">
          {rows.map((b) => (
            <Link key={b.contractId} href={`/business/contracts/${b.contractId}`} className={`${card} block space-y-3 p-4 text-sm hover:border-ax-accent/60`}>
              <header className="flex items-start justify-between gap-2">
                <div><div className="font-medium">{b.clientName}</div><div className="text-xs text-ax-muted">{b.code} · {b.name}</div></div>
                <span className={`rounded px-2 py-0.5 text-xs font-medium ${b.alert === "exceeded" ? "bg-ax-danger/15 text-ax-danger" : b.alert === "warning" ? "bg-ax-warning/15 text-ax-warning" : "bg-ax-success/15 text-ax-success"}`}>
                  {t(`alert.${b.alert}`)}
                </span>
              </header>
              <div className="flex justify-between text-xs text-ax-muted">
                <span>{day(b.current.periodStart)} – {day(b.current.periodEnd)}</span>
                <span className="tabular-nums">{hours(b.current.usedHours)} / {hours(b.available)}</span>
              </div>
              <UsageBar ratio={b.usageRatio} alert={b.alert} />
              <dl className="grid grid-cols-3 gap-2 text-xs tabular-nums">
                <div><dt className="text-ax-muted">{t("carriedIn")}</dt><dd>{hours(b.current.carriedIn)}</dd></div>
                <div><dt className="text-ax-muted">{t("balance")}</dt><dd className={b.current.balance != null && b.current.balance < 0 ? "text-ax-danger" : ""}>{hours(b.current.balance)}</dd></div>
                <div><dt className="text-ax-muted">{t("overage")}</dt><dd className={b.current.overageHours > 0 ? "text-ax-danger" : ""}>{hours(b.current.overageHours)}</dd></div>
              </dl>
              {b.pendingClose > 0 && <p className="text-xs text-ax-warning">{t("pendingClose", { n: b.pendingClose })}</p>}
            </Link>
          ))}
        </div>
      )}
    </Shell>
  );
}

function PeriodStatus({ s }: { s: LedgerRow["status"] }) {
  const t = useTranslations("business.status");
  const cls = s === "closed" ? "bg-ax-surface-2 text-ax-muted" : s === "current" ? "bg-ax-accent/15 text-ax-accent" : "bg-ax-warning/15 text-ax-warning";
  return <span className={`rounded px-2 py-0.5 text-xs font-medium ${cls}`}>{t(s)}</span>;
}

// ---- Extrato do contrato ----
export function ContractStatement({ id }: { id: string }) {
  const t = useTranslations("business");
  const errorText = useErrorText();
  const money = useMoney(); const hours = useHours(); const format = useFormatter();
  const me = useMe();
  const [data, setData] = useState<Statement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api.get<Statement>(`business/contracts/${id}/statement`).then(setData, (e) => setError(errorText(e))), [id, errorText]);
  useEffect(() => {
    let alive = true;
    api.get<Statement>(`business/contracts/${id}/statement`).then((d) => alive && setData(d), (e) => alive && setError(errorText(e)));
    return () => { alive = false; };
  }, [id, errorText]);

  async function act(fn: () => Promise<unknown>) {
    setBusy(true); setNotice(null);
    try { await fn(); await load(); } catch (e) { setNotice(errorText(e)); }
    setBusy(false);
  }
  function addAdjustment(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    void act(async () => {
      await api.post(`business/contracts/${id}/adjustments`, { effectiveOn: String(f.get("effectiveOn")), hours: Number(f.get("hours")), reason: String(f.get("reason")) });
      form.reset();
    });
  }

  if (error) return <Shell title={t("title")}><Empty>{error}</Empty></Shell>;
  if (!data) return <Shell title={t("title")}><Empty>{t("loading")}</Empty></Shell>;
  const c = data.contract;
  const lastClosed = data.periods.find((p) => p.status === "closed");
  const day = (d: string) => format.dateTime(new Date(`${d}T12:00:00Z`), { dateStyle: "short" });

  return (
    <Shell title={`${c.clientName ?? ""} · ${c.code}`}>
      <p className="mb-5 text-sm text-ax-muted">
        {c.name} · {c.hoursIncluded != null ? t("includedPerPeriod", { h: hours(Number(c.hoursIncluded)) }) : t("noIncluded")}
        {c.rolloverHours ? ` · ${t("rolloverOn")}` : ` · ${t("rolloverOff")}`}
      </p>
      {notice && <p role="alert" className="mb-4 text-sm text-ax-danger">{notice}</p>}

      <div className={`${card} mb-8 overflow-x-auto`}>
        <table className="w-full text-sm">
          <thead className="border-b border-ax-border text-left text-xs text-ax-muted">
            <tr>
              <th className="px-4 py-2 font-medium">{t("period")}</th>
              <th className="px-3 py-2 text-right font-medium">{t("included")}</th>
              <th className="px-3 py-2 text-right font-medium">{t("carriedIn")}</th>
              <th className="px-3 py-2 text-right font-medium">{t("adjustments")}</th>
              <th className="px-3 py-2 text-right font-medium">{t("used")}</th>
              <th className="px-3 py-2 text-right font-medium">{t("overage")}</th>
              <th className="px-3 py-2 text-right font-medium">{t("carriedOut")}</th>
              <th className="px-3 py-2 text-right font-medium">{t("revenue")}</th>
              <th className="px-3 py-2 font-medium" />
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {data.periods.map((p) => (
              <tr key={p.periodStart} className="border-b border-ax-border last:border-0">
                <td className="whitespace-nowrap px-4 py-3">{day(p.periodStart)} – {day(p.periodEnd)} <PeriodStatus s={p.status} /></td>
                <td className="px-3 py-3 text-right">{hours(p.includedHours)}</td>
                <td className="px-3 py-3 text-right">{hours(p.carriedIn)}</td>
                <td className="px-3 py-3 text-right">{p.adjustmentHours ? hours(p.adjustmentHours) : "—"}</td>
                <td className="px-3 py-3 text-right font-medium">{hours(p.usedHours)}</td>
                <td className={`px-3 py-3 text-right ${p.overageHours > 0 ? "text-ax-danger" : ""}`}>{hours(p.overageHours)}</td>
                <td className="px-3 py-3 text-right">{hours(p.carriedOut)}</td>
                <td className="px-3 py-3 text-right">{money(p.revenue, p.currency)}</td>
                <td className="px-3 py-3 text-right">
                  {p.status === "open" && <button className={ghostBtn} type="button" disabled={busy} onClick={() => act(() => api.post(`business/contracts/${id}/close`, { periodStart: p.periodStart }))}>{t("close")}</button>}
                  {p.status === "closed" && p === lastClosed && me.role === "admin" && (
                    <button className="text-xs text-ax-muted underline-offset-2 hover:underline" type="button" disabled={busy}
                      onClick={() => act(() => api.post(`business/contracts/${id}/reopen`, { periodStart: p.periodStart }))}>{t("reopen")}</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
        <section>
          <h2 className="mb-3 font-semibold">{t("adjustments")}</h2>
          {data.adjustments.length === 0 ? <Empty>{t("noAdjustments")}</Empty> : (
            <ul className={`${card} divide-y divide-ax-border text-sm`}>
              {data.adjustments.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                  <span><b className={`tabular-nums ${Number(a.hours) < 0 ? "text-ax-danger" : "text-ax-success"}`}>{Number(a.hours) > 0 ? "+" : ""}{hours(Number(a.hours))}</b> · {a.reason}</span>
                  <span className="text-xs text-ax-muted">{day(a.effectiveOn)}{a.createdByName && ` · ${a.createdByName}`}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <form onSubmit={addAdjustment} className={`${card} grid gap-3 self-start p-4 text-sm`} aria-label={t("addAdjustment")}>
          <h2 className="font-semibold">{t("addAdjustment")}</h2>
          <p className="text-xs text-ax-muted">{t("adjustmentHint")}</p>
          <label className="grid gap-1">{t("effectiveOn")}<input className={input} type="date" name="effectiveOn" required /></label>
          <label className="grid gap-1">{t("hoursField")}<input className={input} type="number" name="hours" step="0.5" min="-10000" max="10000" required /></label>
          <label className="grid gap-1">{t("reason")}<input className={input} name="reason" minLength={3} maxLength={500} required /></label>
          <button className={btn} type="submit" disabled={busy}>{t("save")}</button>
        </form>
      </div>
    </Shell>
  );
}

// ---- Fechamento ----
export function Closing() {
  const t = useTranslations("business");
  const errorText = useErrorText();
  const money = useMoney(); const hours = useHours(); const format = useFormatter();
  const thisMonth = useThisMonth();
  const [month, setMonth] = useState<string | null>(null);
  const [rows, setRows] = useState<ClosingRow[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const m = month ?? thisMonth;
  const load = useCallback(() => api.get<ClosingRow[]>(`business/closing?month=${m}`).then(setRows, (e) => { setRows([]); setNotice(errorText(e)); }), [m, errorText]);
  useEffect(() => {
    let alive = true;
    api.get<ClosingRow[]>(`business/closing?month=${m}`).then((r) => alive && setRows(r), (e) => { if (alive) { setRows([]); setNotice(errorText(e)); } });
    return () => { alive = false; };
  }, [m, errorText]);

  async function close(r: ClosingRow) {
    setBusy(true); setNotice(null);
    try { await api.post(`business/contracts/${r.contractId}/close`, { periodStart: r.periodStart }); await load(); } catch (e) { setNotice(errorText(e)); }
    setBusy(false);
  }
  async function download() {
    setNotice(null);
    try {
      const res = await fetch(`${API_URL}/v1/business/closing.csv?month=${m}`, { ...API_INIT, method: "GET" });
      if (!res.ok) throw new ApiError(res.status, "error", null);
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url; a.download = `axion-fechamento-${m}.csv`; a.click();
      URL.revokeObjectURL(url);
    } catch (e) { setNotice(errorText(e)); }
  }

  const closed = rows?.filter((r) => r.status === "closed") ?? [];
  const totals = (rows ?? []).reduce((s, r) => ({ revenue: s.revenue + r.revenue, overage: s.overage + r.overageHours }), { revenue: 0, overage: 0 });
  const day = (d: string) => format.dateTime(new Date(`${d}T12:00:00Z`), { dateStyle: "short" });
  return (
    <Shell title={t("title")} actions={<button className={ghostBtn} type="button" disabled={!closed.length} onClick={download}>{t("exportCsv")}</button>}>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3 text-sm">
        <label className="grid gap-1">{t("month")}<input className={input} type="month" value={m} onChange={(e) => e.target.value && setMonth(e.target.value)} /></label>
        {rows && rows.length > 0 && (
          <p className="text-ax-muted">{t("closingSummary", { closed: closed.length, total: rows.length, revenue: money(totals.revenue), overage: hours(totals.overage) })}</p>
        )}
      </div>
      <p className="mb-5 max-w-3xl text-xs text-ax-muted">{t("closingLead")}</p>
      {notice && <p role="alert" className="mb-4 text-sm text-ax-danger">{notice}</p>}
      {rows === null ? <Empty>{t("loading")}</Empty> : rows.length === 0 ? <Empty>{t("noClosing")}</Empty> : (
        <div className={`${card} overflow-x-auto`}>
          <table className="w-full text-sm">
            <thead className="border-b border-ax-border text-left text-xs text-ax-muted">
              <tr>
                <th className="px-4 py-2 font-medium">{t("client")}</th>
                <th className="px-3 py-2 font-medium">{t("period")}</th>
                <th className="px-3 py-2 text-right font-medium">{t("used")}</th>
                <th className="px-3 py-2 text-right font-medium">{t("overage")}</th>
                <th className="px-3 py-2 text-right font-medium">{t("revenue")}</th>
                <th className="px-3 py-2 font-medium" />
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {rows.map((r) => (
                <tr key={`${r.contractId}-${r.periodStart}`} className="border-b border-ax-border last:border-0">
                  <td className="px-4 py-3"><Link href={`/business/contracts/${r.contractId}`} className="font-medium hover:text-ax-accent">{r.clientName}</Link><div className="text-xs text-ax-muted">{r.code} · {r.name}</div></td>
                  <td className="whitespace-nowrap px-3 py-3">{day(r.periodStart)} – {day(r.periodEnd)} <PeriodStatus s={r.status} /></td>
                  <td className="px-3 py-3 text-right">{hours(r.usedHours)}{r.includedHours != null && <span className="text-ax-muted"> / {hours(r.includedHours + r.carriedIn + r.adjustmentHours)}</span>}</td>
                  <td className={`px-3 py-3 text-right ${r.overageHours > 0 ? "text-ax-danger" : ""}`}>{hours(r.overageHours)}</td>
                  <td className="px-3 py-3 text-right">{money(r.revenue, r.currency)}</td>
                  <td className="px-3 py-3 text-right">{r.status === "open" && <button className={btn} type="button" disabled={busy} onClick={() => close(r)}>{t("close")}</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Shell>
  );
}

// ---- Custo/hora da equipe ----
export function TeamCosts() {
  const t = useTranslations("business");
  const errorText = useErrorText();
  const tr = useTranslations("settings.roles");
  const [rows, setRows] = useState<CostRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    api.get<CostRow[]>("business/costs").then((r) => alive && setRows(r), (e) => { if (alive) { setRows([]); setError(errorText(e)); } });
    return () => { alive = false; };
  }, [errorText]);

  async function save(e: FormEvent<HTMLFormElement>, r: CostRow) {
    e.preventDefault();
    const v = String(new FormData(e.currentTarget).get("cost") ?? "").trim();
    setError(null); setSaved(null);
    try {
      const res = await api.put<{ hourlyCost: string | null }>(`business/costs/${r.identityId}`, { hourlyCost: v === "" ? null : Number(v) });
      setRows((cur) => cur?.map((x) => (x.identityId === r.identityId ? { ...x, hourlyCost: res.hourlyCost } : x)) ?? null);
      setSaved(r.identityId);
    } catch (err) { setError(errorText(err)); }
  }

  return (
    <Shell title={t("title")}>
      <p className="mb-5 max-w-3xl text-sm text-ax-muted">{t("costsLead")}</p>
      {error && <p role="alert" className="mb-4 text-sm text-ax-danger">{error}</p>}
      {rows === null ? <Empty>{t("loading")}</Empty> : rows.length === 0 ? <Empty>{error ?? t("noData")}</Empty> : (
        <ul className={`${card} divide-y divide-ax-border text-sm`}>
          {rows.map((r) => (
            <li key={r.identityId}>
              <form onSubmit={(e) => save(e, r)} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className="min-w-48 flex-1"><div className="font-medium">{r.name}</div><div className="text-xs text-ax-muted">{r.email} · {tr(r.role as "admin")}</div></div>
                <label className="flex items-center gap-2 text-xs text-ax-muted">{t("hourlyCost")}
                  <input className={`${input} w-32 text-right tabular-nums`} name="cost" type="number" min="0" max="100000" step="0.01" defaultValue={r.hourlyCost ?? ""} placeholder="—" />
                </label>
                <button className={ghostBtn} type="submit">{t("save")}</button>
                {saved === r.identityId && <span role="status" className="text-xs text-ax-success">{t("saved")}</span>}
                {!r.hourlyCost && saved !== r.identityId && <span className="text-xs text-ax-warning">{t("noCost")}</span>}
              </form>
            </li>
          ))}
        </ul>
      )}
    </Shell>
  );
}
