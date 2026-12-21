import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import tls from "node:tls";

/**
 * GET por HTTPS com verificação TLS SEMPRE ligada, que se vira com servidores que não enviam a cadeia
 * completa (caso de vários portais do governo: o navegador e o Windows completam a cadeia sozinhos pelo
 * AIA, o Node não). Quando a verificação falha por falta de emissor, lê o certificado do servidor, segue
 * o "CA Issuers" (AIA) até a raiz conferindo cada assinatura e repete a requisição com esses
 * intermediários como `ca` só desta conexão. A raiz continua tendo de ser confiável: estar na lista do
 * Node ou em `extraRoots` (ex.: ICP-Brasil, por SEFAZ_EXTRA_CA_FILE). Nada de rejectUnauthorized: false
 * em requisição que carrega dado.
 */

export interface HttpsResponse { status: number; headers: http.IncomingHttpHeaders; body: string }
export interface HttpsFetchOptions {
  timeoutMs?: number;
  headers?: Record<string, string>;
  /** Raízes confiáveis (padrão: as do Node). */
  roots?: readonly string[];
  /** Raízes adicionais confiáveis, em PEM. */
  extraRoots?: readonly string[];
  /** Intermediários conhecidos (só completam cadeia; a raiz precisa ser confiável). */
  intermediates?: readonly string[];
}

const MISSING_ISSUER = new Set(["UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "UNABLE_TO_GET_ISSUER_CERT", "UNABLE_TO_VERIFY_LEAF_SIGNATURE"]);
/** Intermediários aprendidos por host (vale enquanto o processo vive; o servidor raramente troca a cadeia). */
const learned = new Map<string, string[]>();

export function resetLearnedChains() { learned.clear(); }

/** Raízes extras de SEFAZ_EXTRA_CA_FILE (um ou mais PEM no mesmo arquivo). */
export function extraRootsFromEnv(env: NodeJS.ProcessEnv = process.env): string[] {
  const file = env.SEFAZ_EXTRA_CA_FILE;
  if (!file) return [];
  return splitPem(readFileSync(file, "utf8"));
}

export const splitPem = (s: string) => s.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];

function request(url: URL, opts: HttpsFetchOptions, ca: string[] | undefined): Promise<HttpsResponse> {
  return new Promise((resolve, reject) => {
    const req = https.request(url, {
      method: "GET", headers: opts.headers, timeout: opts.timeoutMs ?? 20_000, ca,
      // conexão nova a cada vez: a cadeia escolhida não vaza para outros usos do agente global
      agent: false,
    }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (c: Buffer) => {
        size += c.length;
        if (size > 5_000_000) { req.destroy(new Error("response too large")); return; }
        chunks.push(c);
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end();
  });
}

/** Só leitura do certificado apresentado (nenhum dado é enviado nesta conexão). */
function peerLeaf(host: string, port: number, timeoutMs: number): Promise<X509Certificate> {
  return new Promise((resolve, reject) => {
    const s = tls.connect({ host, port, servername: host, rejectUnauthorized: false, timeout: timeoutMs }, () => {
      const raw = s.getPeerCertificate(false)?.raw;
      s.end();
      if (!raw) reject(new Error("no peer certificate")); else resolve(new X509Certificate(raw));
    });
    s.on("timeout", () => s.destroy(new Error("timeout")));
    s.on("error", reject);
  });
}

/** Baixa o certificado do emissor (DER ou PEM) apontado pelo AIA. */
function download(url: string, timeoutMs: number): Promise<X509Certificate> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === "https:" ? https : u.protocol === "http:" ? http : null;
    if (!mod) { reject(new Error(`unsupported AIA url ${url}`)); return; }
    const req = mod.get(u, { timeout: timeoutMs }, (res) => {
      if ((res.statusCode ?? 0) >= 300) { res.resume(); reject(new Error(`AIA HTTP ${res.statusCode}`)); return; }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (c: Buffer) => { size += c.length; if (size > 65_536) req.destroy(new Error("AIA too large")); else chunks.push(c); });
      res.on("end", () => { try { resolve(new X509Certificate(Buffer.concat(chunks))); } catch (e) { reject(e as Error); } });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
  });
}

const aiaIssuer = (c: X509Certificate) => /CA Issuers - URI:(\S+)/.exec(c.infoAccess ?? "")?.[1];

/** Segue o AIA a partir do certificado do servidor, conferindo cada assinatura. Devolve os intermediários. */
export async function chainFromAia(host: string, port = 443, timeoutMs = 10_000): Promise<string[]> {
  let cert = await peerLeaf(host, port, timeoutMs);
  const out: string[] = [];
  for (let depth = 0; depth < 4; depth++) {
    const url = aiaIssuer(cert);
    if (!url) break;
    const issuer = await download(url, timeoutMs);
    if (!cert.checkIssued(issuer) || !cert.verify(issuer.publicKey)) throw new Error("AIA issuer does not match");
    if (issuer.checkIssued(issuer)) break; // raiz: confiança vem da lista de raízes, nunca do AIA
    out.push(issuer.toString());
    cert = issuer;
  }
  return out;
}

const errCode = (e: unknown) => (e as { code?: string }).code ?? "";

/** GET com verificação TLS e complemento de cadeia por AIA quando faltar intermediário. */
export async function httpsGet(url: string, opts: HttpsFetchOptions = {}): Promise<HttpsResponse> {
  const u = new URL(url);
  if (u.protocol !== "https:") throw new Error("https only");
  const base = [...(opts.roots ?? tls.rootCertificates), ...(opts.extraRoots ?? []), ...(opts.intermediates ?? [])];
  const key = `${u.hostname}:${u.port || 443}`;
  const known = learned.get(key);
  try {
    return await request(u, opts, [...base, ...(known ?? [])]);
  } catch (e) {
    if (!MISSING_ISSUER.has(errCode(e)) || known) throw e;
    const chain = await chainFromAia(u.hostname, Number(u.port || 443), opts.timeoutMs ?? 10_000)
      .catch((aiaErr: Error) => { throw new Error(`${errCode(e)} (AIA: ${aiaErr.message})`, { cause: e }); });
    const res = await request(u, opts, [...base, ...chain]);
    learned.set(key, chain);
    return res;
  }
}
