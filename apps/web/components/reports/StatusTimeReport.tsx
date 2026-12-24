"use client";

import { useFormatter, useNow, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { useMe } from "@/components/desk/AppShell";
import { Segmented, statusTone } from "@/components/desk/ticket/parts";
import { card, Empty, input, Page } from "@/components/desk/ui";
import { api, ApiError, type Client, type Person, type RunningStatus, type StatusSum, type StatusTimeGroup, type StatusTimeReport, type Team } from "@/lib/desk/api";
import { formatTotal } from "@/lib/desk/duration";

const ROLES = ["admin", "manager", "coordinator"];
const RUNNING: RunningStatus[] = ["new", "open", "pending_customer", "pending_vendor", "on_hold"];
type Unit = "business" | "elapsed";
type Measure = "avg" | "total";

const pick = (s: StatusSum, unit: Unit, measure: Measure) => (measure === "avg" ? (unit === "business" ? s.avgBusinessMinutes : s.avgMinutes) : s.tickets ? (unit === "business" ? s.businessMinutes : s.minutes) : null);
const show = (v: number | null) => (v === null ? "—" : formatTotal(v));
const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Quanto os chamados esperaram em cada status, no período, por fila e por responsável. */
export function StatusTimeReportView() {
  const t = useTranslations("reports.statusTime");
  const me = useMe();
  if (!ROLES.includes(me.role ?? "")) return <Page title={t("title")}><Empty>{t("forbidden")}</Empty></Page>;
  return <Report />;
}

function Report() {
  const t = useTranslations("reports.statusTime");
  const ts = useTranslations("desk.status");
  const format = useFormatter();
  const now = useNow();
  const [f, setF] = useState(() => ({ from: isoDay(new Date(now.getTime() - 29 * 86_400_000)), to: isoDay(now), teamId: "", assigneeId: "", clientId: "" }));
  const [unit, setUnit] = useState<Unit>("business");
  const [measure, setMeasure] = useState<Measure>("avg");
  const [data, setData] = useState<StatusTimeReport | null>(null);
  const [error, setError] = useState<"error" | "invalid" | null>(null);
  const [teams, setTeams] = useState<Team[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [clients, setClients] = useState<Client[]>([]);

  useEffect(() => {
    api.get<Team[]>("teams").then(setTeams, () => {});
    api.get<Person[]>("people").then((p) => setPeople(p.filter((x) => x.role !== "requester")), () => {});
    api.get<Client[]>("clients").then(setClients, () => {});
  }, []);
  useEffect(() => {
    if (!f.from || !f.to) return; // data ainda sendo digitada
    let alive = true;
    const q = new URLSearchParams(Object.entries(f).filter(([, v]) => v));
    api.get<StatusTimeReport>(`reports/status-time?${q}`).then((r) => { if (alive) { setData(r); setError(null); } },
      (e) => alive && setError(e instanceof ApiError && e.status === 400 ? "invalid" : "error"));
    return () => { alive = false; };
  }, [f]);

  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const max = data ? Math.max(1, ...data.statuses.map((s) => pick(s, unit, measure) ?? 0)) : 1;
  const label = "grid gap-1 text-xs text-ax-muted";
  return (
    <Page title={t("title")}>
      <p className="-mt-4 mb-5 max-w-3xl text-sm text-ax-muted">{t("lead")}</p>
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <label className={label}>{t("from")}<input type="date" className={`${input} text-ax-text scheme-dark`} value={f.from} max={f.to} onChange={set("from")} /></label>
        <label className={label}>{t("to")}<input type="date" className={`${input} text-ax-text scheme-dark`} value={f.to} min={f.from} onChange={set("to")} /></label>
        <label className={label}>{t("team")}<select className={`${input} text-ax-text`} value={f.teamId} onChange={set("teamId")}>
          <option value="">{t("allTeams")}</option>{teams.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}<option value="none">{t("noTeam")}</option></select></label>
        <label className={label}>{t("assignee")}<select className={`${input} text-ax-text`} value={f.assigneeId} onChange={set("assigneeId")}>
          <option value="">{t("all")}</option>{people.map((x) => <option key={x.identityId} value={x.identityId}>{x.name}</option>)}<option value="none">{t("noAssignee")}</option></select></label>
        <label className={label}>{t("client")}<select className={`${input} text-ax-text`} value={f.clientId} onChange={set("clientId")}>
          <option value="">{t("allTeams")}</option>{clients.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
      </div>
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <Segmented size="sm" label={t("measure")} value={measure} onChange={setMeasure} options={[{ value: "avg", label: t("avg") }, { value: "total", label: t("total") }]} />
        <Segmented size="sm" label={t("unit")} value={unit} onChange={setUnit} options={[{ value: "business", label: t("business") }, { value: "elapsed", label: t("elapsed") }]} />
        {data && !error && <span className="text-sm text-ax-muted">{t("ticketsCount", { n: data.tickets })}</span>}
      </div>

      {error ? <p role="alert" className="text-sm text-ax-danger">{t(error)}</p> : !data ? <div className="ax-skeleton h-64 rounded-ax-xl" /> : data.tickets === 0 ? <Empty>{t("empty")}</Empty> : (
        <div className="space-y-6">
          <section aria-label={t("status")} className={`${card} p-5`}>
            <ul className="space-y-4">
              {data.statuses.map((s) => (
                <li key={s.status} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-5 gap-y-1.5 text-sm sm:grid-cols-[190px_minmax(0,1fr)_110px_110px]"
                  title={`${ts(s.status)}: ${t("avg")} ${show(pick(s, unit, "avg"))} · ${t("total")} ${show(pick(s, unit, "total"))}`}>
                  <span className="flex items-center gap-2 font-medium"><span aria-hidden className={`size-2 rounded-full ${statusTone(s.status).dot}`} />{ts(s.status)}</span>
                  <span aria-hidden className="col-span-2 row-start-2 h-2.5 rounded-full bg-ax-surface-3 sm:col-span-1 sm:row-start-auto">
                    <span className="block h-full rounded-full bg-ax-accent" style={{ width: `${((pick(s, unit, measure) ?? 0) / max) * 100}%` }} /></span>
                  <b className="text-right font-semibold tabular-nums">{show(pick(s, unit, measure))}</b>
                  <span className="hidden text-right text-xs tabular-nums text-ax-muted sm:block">{format.number(s.tickets)} {t("tickets").toLowerCase()}</span>
                </li>
              ))}
            </ul>
          </section>
          <Groups title={t("byTeam")} first={t("team")} none={t("noTeam")} rows={data.byTeam} unit={unit} measure={measure} />
          <Groups title={t("byAssignee")} first={t("assignee")} none={t("noAssignee")} rows={data.byAssignee} unit={unit} measure={measure} />
          <p className="text-xs text-ax-subtle">{t("ownerNote")}</p>
        </div>
      )}
    </Page>
  );
}

function Groups({ title, first, none, rows, unit, measure }: { title: string; first: string; none: string; rows: StatusTimeGroup[]; unit: Unit; measure: Measure }) {
  const t = useTranslations("reports.statusTime");
  const ts = useTranslations("desk.status");
  return (
    <section className={`${card} overflow-x-auto`}>
      <h2 className="px-5 pb-2 pt-4 text-[15px] font-semibold">{title} <span className="font-normal text-ax-muted">· {t(measure).toLowerCase()}</span></h2>
      <table className="w-full min-w-[760px] text-sm">
        <thead className="text-xs text-ax-muted"><tr className="border-b border-ax-border">
          <th scope="col" className="px-5 py-2 text-left font-medium">{first}</th><th scope="col" className="px-3 py-2 text-right font-medium">{t("tickets")}</th>
          {RUNNING.map((s) => <th key={s} scope="col" className="px-3 py-2 text-right font-medium last:pr-5">{ts(s)}</th>)}
        </tr></thead>
        <tbody className="divide-y divide-ax-border">
          {rows.map((r) => (
            <tr key={r.id ?? "none"}>
              <th scope="row" className={`px-5 py-2.5 text-left font-medium ${r.id ? "" : "text-ax-muted"}`}>{r.id ? r.name ?? "—" : none}</th>
              <td className="px-3 py-2.5 text-right tabular-nums">{r.tickets}</td>
              {RUNNING.map((s) => <td key={s} className="px-3 py-2.5 text-right tabular-nums last:pr-5">{show(pick(r.statuses[s], unit, measure))}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
