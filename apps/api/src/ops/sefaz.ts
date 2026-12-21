import type { SefazStatus } from "@axion/db";
import { BUNDLED_INTERMEDIATES } from "./ca-bundle.js";
import { extraRootsFromEnv, httpsGet, type HttpsResponse } from "./https-fetch.js";

/**
 * Monitor de disponibilidade da NF-e: leitura do portal nacional
 * (https://www.nfe.fazenda.gov.br/portal/disponibilidade.aspx) e o mapa UF → autorizador.
 * Tudo aqui é puro (sem rede, sem banco) para ser testado com o HTML real do portal.
 */

export const SEFAZ_URL = "https://www.nfe.fazenda.gov.br/portal/disponibilidade.aspx";

/** Serviços da tabela do portal (Web Services 4.00), na ordem em que aparecem. */
export const SEFAZ_SERVICES = [
  "authorization", "authorization_result", "disablement", "protocol_query", "service_status", "registry_query", "event_reception",
] as const;
export type SefazService = (typeof SEFAZ_SERVICES)[number] | string;

/** Cabeçalho do portal (sem acento, minúsculo, sem a versão no fim) → chave estável. */
const HEADER_KEYS: Record<string, SefazService> = {
  "autorizacao": "authorization",
  "retorno autorizacao": "authorization_result",
  "inutilizacao": "disablement",
  "consulta protocolo": "protocol_query",
  "status servico": "service_status",
  "consulta cadastro": "registry_query",
  "recepcao evento": "event_reception",
};

export const UFS = ["AC", "AL", "AM", "AP", "BA", "CE", "DF", "ES", "GO", "MA", "MG", "MS", "MT", "PA", "PB",
  "PE", "PI", "PR", "RJ", "RN", "RO", "RR", "RS", "SC", "SE", "SP", "TO"] as const;
export type Uf = (typeof UFS)[number];

/**
 * Quem autoriza a NF-e de cada UF e qual SEFAZ Virtual de Contingência ela usa.
 * Fonte: portal da NF-e, "Relação de Serviços Web" (conferido em 2026-12-21).
 * Observação do portal: na SVRS, Consulta Cadastro só vale para AC, ES, RN, PB e SC.
 */
const OWN: Uf[] = ["AM", "BA", "GO", "MG", "MS", "MT", "PE", "PR", "RS", "SP"];
const SVAN: Uf[] = ["MA"];
const SVC_RS: Uf[] = ["AM", "BA", "GO", "MA", "MS", "MT", "PE", "PR"];

export const primaryAuthorizer = (uf: Uf): string => (OWN.includes(uf) ? uf : SVAN.includes(uf) ? "SVAN" : "SVRS");
export const contingencyAuthorizer = (uf: Uf): string => (SVC_RS.includes(uf) ? "SVC-RS" : "SVC-AN");

export type AuthorizerKind = "state" | "virtual" | "contingency";
export const authorizerKind = (code: string): AuthorizerKind =>
  code.startsWith("SVC") ? "contingency" : code === "SVAN" || code === "SVRS" ? "virtual" : "state";

/** UFs atendidas por um autorizador (normal ou em contingência). */
export function ufsServedBy(code: string): Uf[] {
  return UFS.filter((uf) => (authorizerKind(code) === "contingency" ? contingencyAuthorizer(uf) : primaryAuthorizer(uf)) === code);
}

/** Autorizadores que importam para um conjunto de UFs (normal + contingência). Vazio = todos. */
export function authorizersFor(ufs: readonly string[]): Set<string> | null {
  const valid = ufs.filter((u): u is Uf => (UFS as readonly string[]).includes(u));
  if (!valid.length) return null;
  return new Set(valid.flatMap((uf) => [primaryAuthorizer(uf), contingencyAuthorizer(uf)]));
}

export interface SefazCell { authorizer: string; service: SefazService; status: SefazStatus }
export interface SefazSnapshot {
  /** "Última Verificação" do portal. */
  checkedAt: Date | null;
  cells: SefazCell[];
  /** Coluna "Tempo Médio" como o portal escreve (normalmente "-" ou milissegundos). */
  avgTimes: Record<string, string>;
}

const NAMED: Record<string, string> = {
  nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'",
  aacute: "á", eacute: "é", iacute: "í", oacute: "ó", uacute: "ú", atilde: "ã", otilde: "õ", ccedil: "ç",
  acirc: "â", ecirc: "ê", ocirc: "ô", agrave: "à",
  Aacute: "Á", Eacute: "É", Iacute: "Í", Oacute: "Ó", Uacute: "Ú", Atilde: "Ã", Otilde: "Õ", Ccedil: "Ç",
  Acirc: "Â", Ecirc: "Ê", Ocirc: "Ô", Agrave: "À",
};
/** O ASP.NET costuma escrever acentos como entidades ("Autoriza&#231;&#227;o4"): decodifica antes de comparar. */
export const decodeEntities = (s: string) =>
  s.replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n: string) => NAMED[n] ?? m);
const plain = (html: string) => decodeEntities(html.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** Bolinha do portal → estado. Célula vazia = serviço não oferecido por esse autorizador. */
function cellStatus(html: string): SefazStatus | null {
  const img = /<img[^>]*src\s*=\s*["']([^"']+)["']/i.exec(html)?.[1];
  if (!img) return plain(html) ? "unknown" : null;
  const f = fold(img);
  if (f.includes("verde")) return "green";
  if (f.includes("amarel")) return "yellow";
  if (f.includes("vermelh")) return "red";
  return "unknown";
}

/** "20/12/2026 22:36:30" no horário de Brasília (UTC−3, sem horário de verão desde 2019). */
export function parseBrasiliaDate(s: string): Date | null {
  const m = /(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2})(?::(\d{2}))?/.exec(s);
  if (!m) return null;
  const [, d, mo, y, h, mi, se] = m;
  const date = new Date(`${y}-${mo}-${d}T${h}:${mi}:${se ?? "00"}-03:00`);
  return Number.isNaN(date.getTime()) ? null : date;
}

export class SefazParseError extends Error {}

/** Lê a tabela "Visão Geral de Disponibilidade dos Serviços" do HTML do portal. */
export function parseSefazPage(html: string): SefazSnapshot {
  const table = /<table[^>]*id\s*=\s*["'][^"']*gdvDisponibilidade[^"']*["'][^>]*>([\s\S]*?)<\/table>/i.exec(html)?.[1];
  if (!table) throw new SefazParseError("availability table not found");
  const caption = /<caption[^>]*>([\s\S]*?)<\/caption>/i.exec(table)?.[1] ?? "";
  const checkedAt = parseBrasiliaDate(plain(caption));

  const rows = [...table.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) => m[1]!);
  const headerRow = rows.find((r) => /<th/i.test(r));
  if (!headerRow) throw new SefazParseError("header row not found");
  const headers = [...headerRow.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/gi)].map((m) => fold(plain(m[1]!)).replace(/\d+$/, "").trim());
  if (headers[0] !== "autorizador") throw new SefazParseError(`unexpected first column: ${headers[0]}`);

  const cells: SefazCell[] = [];
  const avgTimes: Record<string, string> = {};
  for (const row of rows) {
    if (row === headerRow) continue;
    const tds = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1]!);
    if (tds.length < 2) continue;
    const authorizer = plain(tds[0]!).toUpperCase();
    if (!/^[A-Z-]{2,10}$/.test(authorizer)) continue;
    tds.slice(1).forEach((td, i) => {
      const header = headers[i + 1] ?? "";
      if (header.startsWith("tempo")) {
        const v = plain(td);
        if (v && v !== "-") avgTimes[authorizer] = v.slice(0, 20);
        return;
      }
      const status = cellStatus(td);
      if (!status) return;
      const service = HEADER_KEYS[header] ?? header.replace(/[^a-z]+/g, "_").replace(/^_|_$/g, "").slice(0, 40);
      if (service.length >= 2) cells.push({ authorizer, service, status });
    });
  }
  if (!cells.length) throw new SefazParseError("no service cells found");
  return { checkedAt, cells, avgTimes };
}

/** Uma requisição GET (injetável nos testes). */
export type HttpGet = (url: string, headers: Record<string, string>, timeoutMs: number) => Promise<HttpsResponse>;

const defaultGet: HttpGet = (url, headers, timeoutMs) =>
  httpsGet(url, { headers, timeoutMs, intermediates: BUNDLED_INTERMEDIATES, extraRoots: extraRootsFromEnv() });

/**
 * Baixa a página. O portal é ASP.NET com detecção de cookie: a primeira resposta redireciona para
 * ?AspxAutoDetectCookieSupport=1 e grava um cookie; sem devolvê-lo, entra em laço. Por isso os
 * redirecionamentos são seguidos à mão, levando os cookies recebidos. TLS sempre verificado
 * (ver https-fetch.ts para a cadeia do Let's Encrypt "Root YR").
 */
export async function fetchSefazPage(url = SEFAZ_URL, timeoutMs = 20_000, get: HttpGet = defaultGet): Promise<string> {
  const jar = new Map<string, string>();
  let next = url;
  const deadline = Date.now() + timeoutMs;
  for (let hop = 0; hop < 6; hop++) {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error("timeout");
    const res = await get(next, {
      "User-Agent": "AXION-Observability/1.0 (+status monitor)",
      Accept: "text/html",
      "Accept-Language": "pt-BR",
      ...(jar.size ? { Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") } : {}),
    }, left);
    const setCookie = res.headers["set-cookie"];
    for (const c of Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : []) {
      const [pair] = c.split(";");
      const eq = pair!.indexOf("=");
      if (eq > 0) jar.set(pair!.slice(0, eq).trim(), pair!.slice(eq + 1).trim());
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.location;
      if (!loc) throw new Error(`redirect without location (${res.status})`);
      next = new URL(loc, next).toString();
      if (!next.startsWith("https://")) throw new Error("redirect to non-https");
      continue;
    }
    if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`);
    return res.body;
  }
  throw new Error("too many redirects");
}
