"use client";

import { useFormatter, useTranslations } from "next-intl";
import { Tooltip } from "@/components/ui/primitives";
import { contingencyAuthorizer, KNOWN_SERVICES, overallOf, primaryAuthorizer, SEFAZ_PORTAL, type AuthorizerReport, type Bucket, type SefazReport, type SefazStatus } from "@/lib/ops";

const DOT: Record<Bucket, string> = {
  green: "bg-ax-success", yellow: "bg-ax-warning", red: "bg-ax-danger", unknown: "bg-ax-muted", none: "bg-ax-surface-3",
};
const TEXT: Record<SefazStatus | "none", string> = {
  green: "text-ax-success", yellow: "text-ax-warning", red: "text-ax-danger", unknown: "text-ax-muted", none: "text-ax-muted",
};
const card = "rounded-ax-xl border border-ax-border bg-ax-surface shadow-ax-card";

export function StatusDot({ s, size = 10, label }: { s: Bucket; size?: number; label?: string }) {
  return <span role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}
    className={`inline-block shrink-0 rounded-full ${DOT[s]}`} style={{ width: size, height: size }} />;
}


/** Faixa no topo: situação geral, última verificação do portal e aviso de coleta parada. */
export function SefazSummary({ r }: { r: SefazReport }) {
  const t = useTranslations("ops");
  const format = useFormatter();
  const overall = overallOf(r);
  const when = (s: string) => format.dateTime(new Date(s), { dateStyle: "short", timeStyle: "medium" });
  const issues = r.authorizers.filter((a) => a.overall === "red" || a.overall === "yellow");
  return (
    <section className={`${card} flex flex-wrap items-center gap-4 p-5`} aria-live="polite">
      <StatusDot s={r.stale ? "unknown" : overall} size={14} />
      <div className="min-w-0 flex-1">
        <p className={`text-lg font-semibold ${TEXT[r.stale ? "unknown" : overall]}`}>
          {r.stale ? t("summary.stale") : t(`summary.${overall}`, { count: issues.length })}
        </p>
        <p className="text-xs text-ax-muted">
          {r.lastPoll?.sourceCheckedAt ? t("summary.checkedAt", { date: when(r.lastPoll.sourceCheckedAt) }) : t("summary.noData")}
          {r.lastPoll && <> · {t("summary.polledAt", { date: when(r.lastPoll.polledAt) })}</>}
        </p>
      </div>
      <a href={SEFAZ_PORTAL} target="_blank" rel="noopener noreferrer" className="w-full text-xs text-ax-muted underline-offset-2 sm:w-auto hover:text-ax-text hover:underline">
        {t("summary.source")}
      </a>
    </section>
  );
}

/** Uma linha por autorizador: estado por serviço, disponibilidade da Autorização e as últimas 24 h. */
export function SefazGrid({ r }: { r: SefazReport }) {
  const t = useTranslations("ops");
  const format = useFormatter();
  const services = r.services;
  const svc = (k: string) => ((KNOWN_SERVICES as readonly string[]).includes(k) ? t(`services.${k}` as "services.authorization") : k);
  const status = (s: SefazStatus) => t(`status.${s}`);
  if (!r.authorizers.length) return <div className={`${card} p-8 text-center text-sm text-ax-muted`}>{t("empty")}</div>;
  return (
    <div className={`${card} overflow-x-auto`}>
      <table className="w-full min-w-[56rem] text-sm">
        <caption className="sr-only">{t("grid.caption")}</caption>
        <thead>
          <tr className="border-b border-ax-border text-left text-[11px] uppercase tracking-wider text-ax-subtle">
            <th scope="col" className="px-4 py-3 font-semibold">{t("grid.authorizer")}</th>
            {services.map((s) => <th key={s} scope="col" className="px-1.5 py-3 text-center font-semibold"><span className="mx-auto block max-w-20 leading-tight">{svc(s)}</span></th>)}
            <th scope="col" className="px-3 py-3 text-right font-semibold">{t("grid.uptime24")}</th>
            <th scope="col" className="px-3 py-3 text-right font-semibold">{t("grid.uptime7")}</th>
            <th scope="col" className="px-4 py-3 font-semibold">{t("grid.last24")}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-ax-border">
          {r.authorizers.map((a) => (
            <tr key={a.code} className={a.overall === "red" ? "bg-ax-danger/5" : a.overall === "yellow" ? "bg-ax-warning/5" : undefined}>
              <th scope="row" className="px-4 py-3 text-left font-normal">
                <Tooltip content={a.ufs.length ? t("grid.servesUfs", { ufs: a.ufs.join(", ") }) : t(`kind.${a.kind}`)}>
                  <span className="flex items-center gap-2 whitespace-nowrap">
                    <StatusDot s={a.overall} />
                    <span className="font-semibold">{a.code}</span>
                    <span className="rounded bg-ax-surface-2 px-1.5 py-0.5 text-[10.5px] text-ax-muted">{t(`kind.${a.kind}`)}</span>
                  </span>
                </Tooltip>
              </th>
              {services.map((s) => {
                const c = a.services[s];
                return (
                  <td key={s} className="px-1.5 py-3 text-center">
                    {c ? (
                      <Tooltip content={t("grid.since", { status: status(c.status), date: format.dateTime(new Date(c.since), { dateStyle: "short", timeStyle: "short" }) })}>
                        <span className="inline-grid size-6 place-items-center"><StatusDot s={c.status} label={`${svc(s)}: ${status(c.status)}`} /></span>
                      </Tooltip>
                    ) : <span className="text-ax-subtle" title={t("grid.notOffered")}>—</span>}
                  </td>
                );
              })}
              <UptimeCell u={a.uptime.h24} />
              <UptimeCell u={a.uptime.d7} />
              <td className="px-4 py-3"><Timeline a={a} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 100%, 99,95%, 99,5%, 96,5%: casas só quando dizem algo. */
function usePct() {
  const format = useFormatter();
  return (x: number) => format.number(x, { style: "percent", maximumFractionDigits: x >= 0.9995 || x === 0 ? 0 : x >= 0.999 ? 2 : 1 });
}

function UptimeCell({ u }: { u: AuthorizerReport["uptime"]["h24"] }) {
  const t = useTranslations("ops");
  const pct = usePct();
  if (!u.coveredMinutes) return <td className="px-3 py-3 text-right text-ax-muted">—</td>;
  const up = 1 - u.red;
  return (
    <td className="px-3 py-3 text-right tabular-nums">
      <Tooltip content={t("grid.uptimeTip", { green: pct(u.green), yellow: pct(u.yellow), red: pct(u.red), hours: Math.round(u.coveredMinutes / 60) })}>
        <span className={up >= 0.999 ? "text-ax-text" : up >= 0.99 ? "text-ax-warning" : "text-ax-danger"}>{pct(up)}</span>
      </Tooltip>
    </td>
  );
}

function Timeline({ a }: { a: AuthorizerReport }) {
  const t = useTranslations("ops");
  return (
    <div className="flex h-6 w-[143px] items-end gap-px" role="img" aria-label={t("grid.timelineLabel", { code: a.code })}>
      {a.timeline.map((b, i) => (
        <span key={i} className={`w-[2px] rounded-[1px] ${DOT[b]} ${b === "green" ? "h-4 opacity-70" : b === "none" ? "h-2" : "h-6"}`} />
      ))}
    </div>
  );
}

/** Ocorrências (amarelo/vermelho) dos últimos 7 dias. */
export function SefazIncidents({ r }: { r: SefazReport }) {
  const t = useTranslations("ops");
  const format = useFormatter();
  const svc = (k: string) => ((KNOWN_SERVICES as readonly string[]).includes(k) ? t(`services.${k}` as "services.authorization") : k);
  const dur = (m: number) => (m < 60 ? t("incidents.minutes", { n: m }) : t("incidents.hours", { h: Math.floor(m / 60), m: m % 60 }));
  return (
    <section className={`${card} p-5`}>
      <h2 className="mb-3 font-semibold">{t("incidents.title")}</h2>
      {r.incidents.length === 0 ? <p className="text-sm text-ax-muted">{t("incidents.none")}</p> : (
        <ul className="divide-y divide-ax-border text-sm">
          {r.incidents.map((i, k) => (
            <li key={`${i.authorizer}-${i.status}-${i.startedAt}-${k}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
              <StatusDot s={i.status} />
              <span className="font-medium">{i.authorizer}</span>
              <span className="min-w-0 text-ax-muted">{i.services.length >= 5 ? t("incidents.manyServices", { n: i.services.length }) : i.services.map(svc).join(", ")}</span>
              <span className={`text-xs ${TEXT[i.status]}`}>{t(`status.${i.status}`)}</span>
              <span className="ml-auto text-xs tabular-nums text-ax-muted">
                {format.dateTime(new Date(i.startedAt), { dateStyle: "short", timeStyle: "short" })}
                {" · "}{i.endedAt ? dur(i.minutes) : t("incidents.ongoing", { d: dur(i.minutes) })}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function SefazLegend() {
  const t = useTranslations("ops");
  return (
    <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ax-muted">
      {(["green", "yellow", "red"] as const).map((s) => <span key={s} className="inline-flex items-center gap-1.5"><StatusDot s={s} size={8} />{t(`legend.${s}`)}</span>)}
      <span className="inline-flex items-center gap-1.5"><StatusDot s="none" size={8} />{t("legend.none")}</span>
    </p>
  );
}

/**
 * Leitura por UF, para quem emite a nota: o autorizador da UF, a contingência dela e, se o normal caiu
 * e a contingência está de pé, a dica de emitir em contingência (SVC).
 */
export function UfCards({ r, ufs }: { r: SefazReport; ufs: string[] }) {
  const t = useTranslations("ops");
  if (!ufs.length) return null;
  const by = new Map(r.authorizers.map((a) => [a.code, a]));
  return (
    <section aria-label={t("uf.title")} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      {ufs.map((uf) => {
        const main = by.get(primaryAuthorizer(uf)), cont = by.get(contingencyAuthorizer(uf));
        const s = (main?.services.authorization?.status ?? "unknown") as SefazStatus;
        const cs = (cont?.services.authorization?.status ?? "unknown") as SefazStatus;
        const tip = s === "red" && cs === "green" ? "useContingency" : s === "red" ? "down" : s === "yellow" ? "unstable" : s === "green" ? "ok" : "unknown";
        return (
          <article key={uf} className={`${card} flex gap-3 p-4 ${s === "red" ? "border-ax-danger/50" : s === "yellow" ? "border-ax-warning/50" : ""}`}>
            <span className={`grid size-10 shrink-0 place-items-center rounded-ax text-sm font-bold ${s === "red" ? "bg-ax-danger/15 text-ax-danger" : s === "yellow" ? "bg-ax-warning/15 text-ax-warning" : s === "green" ? "bg-ax-success/15 text-ax-success" : "bg-ax-surface-2 text-ax-muted"}`}>{uf}</span>
            <div className="min-w-0 text-sm">
              <p className={`font-semibold ${TEXT[s]}`}>{t(`uf.${tip}`)}</p>
              <p className="text-xs text-ax-muted">
                {t("uf.via", { a: primaryAuthorizer(uf) })} · {t("uf.contingency", { a: contingencyAuthorizer(uf), status: t(`status.${cs}`) })}
              </p>
            </div>
          </article>
        );
      })}
    </section>
  );
}
