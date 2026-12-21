/** Tipos do painel de Observabilidade (SEFAZ NF-e) e da página pública de status. */

export type SefazStatus = "green" | "yellow" | "red" | "unknown";
export type Bucket = SefazStatus | "none";
export interface Uptime { green: number; yellow: number; red: number; coveredMinutes: number }
export interface AuthorizerReport {
  code: string; kind: "state" | "virtual" | "contingency"; ufs: string[]; overall: SefazStatus;
  services: Record<string, { status: SefazStatus; since: string }>; avgTime: string | null;
  uptime: { h24: Uptime; d7: Uptime }; timeline: Bucket[];
}
export interface Incident { authorizer: string; services: string[]; status: "yellow" | "red"; startedAt: string; endedAt: string | null; minutes: number }
export interface SefazReport {
  generatedAt: string;
  lastPoll: { polledAt: string; sourceCheckedAt: string | null; ok: boolean; error: string | null } | null;
  stale: boolean; services: string[]; authorizers: AuthorizerReport[]; incidents: Incident[];
}
export interface InternalReport extends SefazReport { filterUfs: string[]; watchedUfs: string[] }
export interface PublicReport extends SefazReport { title: string; organization: string; ufs: string[] }
export interface StatusPage { slug: string; enabled: boolean; title: string | null; ufs: string[]; updatedAt: string }

export const UFS = ["AC", "AL", "AM", "AP", "BA", "CE", "DF", "ES", "GO", "MA", "MG", "MS", "MT", "PA", "PB",
  "PE", "PI", "PR", "RJ", "RN", "RO", "RR", "RS", "SC", "SE", "SP", "TO"] as const;

/** Serviços conhecidos (as demais chaves aparecem pelo nome técnico). */
export const KNOWN_SERVICES = [
  "authorization", "authorization_result", "disablement", "protocol_query", "service_status", "registry_query", "event_reception",
] as const;

export const SEFAZ_PORTAL = "https://www.nfe.fazenda.gov.br/portal/disponibilidade.aspx";

/** Situação geral: pior estado entre os autorizadores listados. */
export function overallOf(r: SefazReport): SefazStatus | "none" {
  if (!r.authorizers.length) return "none";
  const rank = { green: 1, unknown: 2, yellow: 3, red: 4 } as const;
  return r.authorizers.reduce<SefazStatus>((w, a) => (rank[a.overall] > rank[w] ? a.overall : w), "green");
}

/** Mesmo mapa da API (apps/api/src/ops/sefaz.ts): quem autoriza cada UF e a contingência dela. */
const OWN = ["AM", "BA", "GO", "MG", "MS", "MT", "PE", "PR", "RS", "SP"];
const SVC_RS = ["AM", "BA", "GO", "MA", "MS", "MT", "PE", "PR"];
export const primaryAuthorizer = (uf: string) => (OWN.includes(uf) ? uf : uf === "MA" ? "SVAN" : "SVRS");
export const contingencyAuthorizer = (uf: string) => (SVC_RS.includes(uf) ? "SVC-RS" : "SVC-AN");
