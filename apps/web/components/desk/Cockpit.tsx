"use client";

import { useFormatter, useNow, useTranslations } from "next-intl";
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "@/i18n/navigation";
import { api, PRIORITIES, type Cockpit as Data } from "@/lib/desk/api";
import { useMe } from "./AppShell";
import { card, Page, PriorityBadge, SlaDue } from "./ui";

// Duas séries validadas (dataviz validate_palette, dark #1C1D21): abertos x resolvidos.
const OPENED = "#F0652A";
const CLOSED = "#4F7CE8";

/** Tela inicial: como estão as coisas agora. Atualiza sozinha a cada minuto. */
export function Cockpit() {
  const t = useTranslations("desk.cockpit");
  const me = useMe();
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const [d, setD] = useState<Data | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () => api.get<Data>("insights/cockpit").then((r) => { if (alive) { setD(r); setFailed(false); } }, () => alive && setFailed(true));
    void load();
    const id = setInterval(load, 60_000);
    return () => { alive = false; clearInterval(id); };
  }, []);

  const first = me.identity.name.split(" ")[0];
  const h = (n: number) => format.number(n, { maximumFractionDigits: 1 });

  return (
    <Page title={t("hello", { name: first })}
      actions={<span className="text-sm text-ax-muted">{format.dateTime(now, { weekday: "long", day: "numeric", month: "long" })}</span>}>
      {failed && !d && <p role="alert" className="text-sm text-ax-danger">{t("error")}</p>}
      {!d ? <div className="h-40 animate-pulse rounded-ax-lg bg-ax-surface" aria-busy="true" /> : (
        <div className="space-y-6">
          {d.tickets.total === 0 && d.clients.total === 0 && <FirstSteps />}

          <section aria-label={t("kpis")} className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            <Kpi href="/tickets" label={t("open")} value={d.tickets.open} sub={t("unassigned", { n: d.tickets.unassigned })} />
            <Kpi label={t("openedToday")} value={d.tickets.openedToday} sub={t("month", { n: d.tickets.openedMonth })} />
            <Kpi label={t("closedToday")} value={d.tickets.closedToday} sub={t("month", { n: d.tickets.closedMonth })} />
            <Kpi label={t("breached")} value={d.tickets.breached} tone={d.tickets.breached ? "danger" : undefined}
              sub={t("dueSoon", { n: d.tickets.dueSoon })} />
            <Kpi href="/clients" label={t("clients")} value={d.clients.active} sub={t("clientsTotal", { n: d.clients.total })} />
            <Kpi label={t("hoursToday")} value={`${h(d.hours.today)} h`} sub={t("hoursMonth", { h: h(d.hours.month), b: h(d.hours.monthBillable) })} />
          </section>

          <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
            <Panel title={t("trend")}><Trend series={d.series} /></Panel>
            <Panel title={t("byPriority")}>
              <ul className="space-y-3 text-sm">
                {PRIORITIES.map((p) => {
                  const v = d.tickets.byPriority[p];
                  const max = Math.max(1, ...PRIORITIES.map((x) => d.tickets.byPriority[x]));
                  return (
                    <li key={p} className="grid grid-cols-[80px_1fr_32px] items-center gap-3">
                      <PriorityBadge p={p} />
                      <span className="h-2 rounded-full bg-ax-surface-2">
                        <span className="block h-2 rounded-full bg-ax-accent" style={{ width: `${(v / max) * 100}%` }} />
                      </span>
                      <span className="text-right tabular-nums">{v}</span>
                    </li>
                  );
                })}
              </ul>
              {d.ai.pendingApprovals > 0 && (
                <p className="mt-4 rounded-ax-sm bg-ax-accent/10 px-3 py-2 text-xs text-ax-accent">{t("aiPending", { n: d.ai.pendingApprovals })}</p>
              )}
            </Panel>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Panel title={t("urgent")}>
              {d.urgent.length === 0 ? <p className="text-sm text-ax-muted">{t("urgentEmpty")}</p> : (
                <ul className="divide-y divide-ax-border text-sm">
                  {d.urgent.map((u) => (
                    <li key={u.id}>
                      <Link href={`/tickets/${u.id}`} className="flex items-center gap-3 py-2 hover:text-ax-accent">
                        <span className="w-10 text-ax-muted tabular-nums">#{u.number}</span>
                        <span className="flex-1 truncate">{u.subject}</span>
                        <PriorityBadge p={u.priority} />
                        <span className="w-24 text-right"><SlaDue t={u} /></span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
            <Panel title={t("topClients")}>
              {d.topClients.length === 0 ? <p className="text-sm text-ax-muted">{t("topClientsEmpty")}</p> : (
                <ul className="divide-y divide-ax-border text-sm">
                  {d.topClients.map((c) => (
                    <li key={c.id}>
                      <Link href={`/clients/${c.id}`} className="flex justify-between py-2 hover:text-ax-accent">
                        <span className="truncate">{c.name}</span><span className="tabular-nums text-ax-muted">{t("openN", { n: c.open })}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </div>
        </div>
      )}
    </Page>
  );
}

function Kpi({ label, value, sub, href, tone }: { label: string; value: ReactNode; sub?: string; href?: string; tone?: "danger" }) {
  const body = (
    <>
      <p className="text-xs text-ax-muted">{label}</p>
      <p className={`mt-1 text-3xl font-semibold tabular-nums ${tone === "danger" ? "text-ax-danger" : ""}`}>{value}</p>
      {sub && <p className="mt-1 text-xs text-ax-muted">{sub}</p>}
    </>
  );
  const cls = `${card} block p-4`;
  return href ? <Link href={href} className={`${cls} hover:border-ax-accent/60`}>{body}</Link> : <div className={cls}>{body}</div>;
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={`${card} p-4`} aria-label={title}>
      <h2 className="mb-4 text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}

/** Barras agrupadas por dia: abertos x resolvidos (14 dias). Tooltip por barra e tabela para leitor de tela. */
function Trend({ series }: { series: Data["series"] }) {
  const t = useTranslations("desk.cockpit");
  const format = useFormatter();
  const [hover, setHover] = useState<number | null>(null);
  const W = 560, H = 160, pad = 20;
  const max = Math.max(1, ...series.flatMap((s) => [s.opened, s.closed]));
  const slot = (W - pad) / series.length;
  const bw = Math.max(3, Math.min(10, slot / 2 - 3));
  const y = (v: number) => H - pad - (v / max) * (H - pad * 2);
  const day = (s: string) => format.dateTime(new Date(`${s}T12:00:00`), { day: "2-digit", month: "2-digit" });
  const hv = hover === null ? null : series[hover];

  return (
    <div>
      <div className="mb-2 flex items-center gap-4 text-xs text-ax-muted">
        <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm" style={{ background: OPENED }} />{t("opened")}</span>
        <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm" style={{ background: CLOSED }} />{t("closed")}</span>
        <span className="ml-auto h-4 tabular-nums">{hv && `${day(hv.day)}: ${t("opened")} ${hv.opened} · ${t("closed")} ${hv.closed}`}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={t("trend")} onMouseLeave={() => setHover(null)}>
        <line x1={pad} x2={W} y1={H - pad} y2={H - pad} className="stroke-ax-border" />
        <text x={pad - 6} y={y(max) + 4} textAnchor="end" className="fill-ax-muted text-[10px]">{max}</text>
        {series.map((s, i) => {
          const cx = pad + slot * i + slot / 2;
          return (
            <g key={s.day} onMouseEnter={() => setHover(i)}>
              <rect x={pad + slot * i} y={0} width={slot} height={H} fill={hover === i ? "currentColor" : "transparent"} opacity={0.05} />
              {s.opened > 0 && <rect x={cx - bw - 1} y={y(s.opened)} width={bw} height={H - pad - y(s.opened)} rx={2} fill={OPENED} />}
              {s.closed > 0 && <rect x={cx + 1} y={y(s.closed)} width={bw} height={H - pad - y(s.closed)} rx={2} fill={CLOSED} />}
              {(i % 2 === 1 || i === series.length - 1) && (
                <text x={cx} y={H - 4} textAnchor="middle" className="fill-ax-muted text-[10px]">{day(s.day)}</text>
              )}
            </g>
          );
        })}
      </svg>
      <table className="sr-only">
        <caption>{t("trend")}</caption>
        <thead><tr><th>{t("day")}</th><th>{t("opened")}</th><th>{t("closed")}</th></tr></thead>
        <tbody>{series.map((s) => <tr key={s.day}><td>{day(s.day)}</td><td>{s.opened}</td><td>{s.closed}</td></tr>)}</tbody>
      </table>
    </div>
  );
}

function FirstSteps() {
  const t = useTranslations("desk.cockpit.steps");
  const items = [["client", "/clients"], ["ticket", "/tickets"], ["sla", "/sla"]] as const;
  return (
    <section className={`${card} p-4`} aria-label={t("title")}>
      <h2 className="mb-3 text-sm font-semibold">{t("title")}</h2>
      <ol className="grid gap-3 md:grid-cols-3">
        {items.map(([k, href], i) => (
          <li key={k}>
            <Link href={href} className="flex gap-3 rounded-ax border border-ax-border p-3 text-sm hover:border-ax-accent/60">
              <span className="grid size-7 flex-none place-items-center rounded-full bg-ax-accent/15 text-xs font-bold text-ax-accent">{i + 1}</span>
              <span><b className="block">{t(`${k}.title`)}</b><span className="text-xs text-ax-muted">{t(`${k}.body`)}</span></span>
            </Link>
          </li>
        ))}
      </ol>
    </section>
  );
}
