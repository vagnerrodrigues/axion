import type { SefazStatus } from "@axion/db";
import { authorizerKind, authorizersFor, SEFAZ_SERVICES, ufsServedBy, type AuthorizerKind } from "./sefaz.js";

export interface PeriodRow {
  authorizer: string; service: string; status: SefazStatus; startedAt: Date; endedAt: Date | null; lastSeenAt: Date;
}
export interface PollRow { polledAt: Date; sourceCheckedAt: Date | null; ok: boolean; error: string | null; avgTimes: Record<string, string> }

/** Cor da linha do tempo: pior estado da janela; "none" = sem coleta. */
export type Bucket = SefazStatus | "none";

export interface AuthorizerReport {
  code: string;
  kind: AuthorizerKind;
  ufs: string[];
  /** Pior estado atual entre os serviços. */
  overall: SefazStatus;
  services: Record<string, { status: SefazStatus; since: string }>;
  avgTime: string | null;
  /** Disponibilidade da Autorização (fração do tempo com coleta em verde / amarelo / vermelho). */
  uptime: { h24: Uptime; d7: Uptime };
  /** Últimas 24 h em janelas de 30 min (mais antiga primeiro), pior estado entre os serviços. */
  timeline: Bucket[];
}
export interface Uptime { green: number; yellow: number; red: number; coveredMinutes: number }
/** Ocorrência: serviços do mesmo autorizador que mudaram juntos para o mesmo estado viram uma linha só. */
export interface Incident {
  authorizer: string; services: string[]; status: "yellow" | "red"; startedAt: string; endedAt: string | null; minutes: number;
}
export interface SefazReport {
  generatedAt: string;
  lastPoll: { polledAt: string; sourceCheckedAt: string | null; ok: boolean; error: string | null } | null;
  /** Última coleta bem-sucedida há mais de 15 min (monitor parado ou portal fora do ar). */
  stale: boolean;
  services: string[];
  authorizers: AuthorizerReport[];
  incidents: Incident[];
}

const RANK: Record<Bucket, number> = { none: 0, green: 1, unknown: 2, yellow: 3, red: 4 };
const worst = (a: Bucket, b: Bucket): Bucket => (RANK[b] > RANK[a] ? b : a);
/** Período aberto vale até a última coleta que o viu (buraco sem coleta não conta como disponível). */
const endOf = (p: PeriodRow) => (p.endedAt ?? p.lastSeenAt).getTime();
const ORDER = (code: string) => ({ state: 0, virtual: 1, contingency: 2 })[authorizerKind(code)];

function uptime(periods: PeriodRow[], from: number, to: number): Uptime {
  const ms = { green: 0, yellow: 0, red: 0, unknown: 0 } as Record<SefazStatus, number>;
  for (const p of periods) {
    const s = Math.max(p.startedAt.getTime(), from), e = Math.min(endOf(p), to);
    if (e > s) ms[p.status] += e - s;
  }
  const total = ms.green + ms.yellow + ms.red + ms.unknown;
  const f = (x: number) => (total ? x / total : 0);
  return { green: f(ms.green), yellow: f(ms.yellow), red: f(ms.red), coveredMinutes: Math.round(total / 60_000) };
}

/**
 * Monta o painel a partir dos períodos (últimos 7 dias + abertos) e das coletas recentes.
 * `ufs` filtra para os autorizadores dessas UFs (normal + contingência); vazio = todos.
 */
export function buildReport(periods: PeriodRow[], lastPoll: PollRow | null, lastOk: PollRow | null, now: Date, ufs: readonly string[] = []): SefazReport {
  const t = now.getTime();
  const filter = authorizersFor(ufs);
  const by = new Map<string, PeriodRow[]>();
  for (const p of periods) {
    if (filter && !filter.has(p.authorizer)) continue;
    (by.get(p.authorizer) ?? by.set(p.authorizer, []).get(p.authorizer)!).push(p);
  }
  const services = new Set<string>(SEFAZ_SERVICES);
  const STEP = 30 * 60_000, start24 = t - 48 * STEP;

  const authorizers: AuthorizerReport[] = [...by.entries()].map(([code, ps]) => {
    const current: AuthorizerReport["services"] = {};
    let overall: SefazStatus = "green";
    for (const p of ps) {
      if (p.endedAt) continue;
      services.add(p.service);
      current[p.service] = { status: p.status, since: p.startedAt.toISOString() };
      overall = worst(overall, p.status) as SefazStatus;
    }
    if (!Object.keys(current).length) overall = "unknown";
    const timeline: Bucket[] = Array.from({ length: 48 }, () => "none");
    for (const p of ps) {
      const s = Math.max(p.startedAt.getTime(), start24), e = Math.min(endOf(p), t);
      if (e < s) continue;
      const first = Math.floor((s - start24) / STEP), last = Math.min(47, Math.floor((e - start24) / STEP));
      for (let i = Math.max(0, first); i <= last; i++) timeline[i] = worst(timeline[i]!, p.status);
    }
    const auth = ps.filter((p) => p.service === "authorization");
    return {
      code, kind: authorizerKind(code), ufs: ufsServedBy(code), overall, services: current,
      avgTime: lastOk?.avgTimes?.[code] ?? null,
      uptime: { h24: uptime(auth, t - 24 * 3_600_000, t), d7: uptime(auth, t - 7 * 24 * 3_600_000, t) },
      timeline,
    };
  }).sort((a, b) => ORDER(a.code) - ORDER(b.code) || a.code.localeCompare(b.code));

  const groups = new Map<string, { authorizer: string; status: "yellow" | "red"; start: number; end: number | null; services: string[] }>();
  for (const p of periods) {
    if (p.status !== "red" && p.status !== "yellow") continue;
    if (filter && !filter.has(p.authorizer)) continue;
    if (endOf(p) < t - 7 * 24 * 3_600_000) continue;
    const key = `${p.authorizer}|${p.status}|${Math.floor(p.startedAt.getTime() / 60_000)}`;
    const g = groups.get(key) ?? groups.set(key, { authorizer: p.authorizer, status: p.status, start: p.startedAt.getTime(), end: 0, services: [] }).get(key)!;
    g.services.push(p.service);
    g.end = p.endedAt === null || g.end === null ? null : Math.max(g.end, p.endedAt.getTime());
  }
  const order = [...services];
  const incidents: Incident[] = [...groups.values()]
    .sort((a, b) => b.start - a.start || a.authorizer.localeCompare(b.authorizer))
    .slice(0, 50)
    .map((g) => ({
      authorizer: g.authorizer, status: g.status, services: g.services.sort((a, b) => order.indexOf(a) - order.indexOf(b)),
      startedAt: new Date(g.start).toISOString(), endedAt: g.end === null ? null : new Date(g.end).toISOString(),
      minutes: Math.max(0, Math.round(((g.end ?? t) - g.start) / 60_000)),
    }));

  return {
    generatedAt: now.toISOString(),
    lastPoll: lastPoll && {
      polledAt: lastPoll.polledAt.toISOString(), sourceCheckedAt: lastPoll.sourceCheckedAt?.toISOString() ?? null, ok: lastPoll.ok, error: lastPoll.error,
    },
    stale: !lastOk || t - lastOk.polledAt.getTime() > 15 * 60_000,
    services: [...services],
    authorizers,
    incidents,
  };
}
