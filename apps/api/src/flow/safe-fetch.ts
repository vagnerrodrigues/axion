import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";

/** Faixas que não são internet pública: rede local, loopback, link-local (metadados de nuvem), CGNAT, multicast etc. */
const blocked = new net.BlockList();
for (const [a, p] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) blocked.addSubnet(a, p, "ipv4");
for (const [a, p] of [["::", 128], ["::1", 128], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["100::", 64], ["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8]] as const)
  blocked.addSubnet(a, p, "ipv6");

export function isPublicAddress(ip: string): boolean {
  const v = net.isIP(ip);
  if (v === 4) return !blocked.check(ip, "ipv4");
  if (v !== 6) return false;
  // IPv4 mapeado (::ffff:10.0.0.1), em qualquer grafia: vale a regra do IPv4.
  const canon = new URL(`http://[${ip.split("%")[0]}]`).hostname.slice(1, -1);
  const m = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(canon);
  if (m) { const a = parseInt(m[1]!, 16), b = parseInt(m[2]!, 16); return isPublicAddress(`${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`); }
  return !blocked.check(canon, "ipv6");
}

export class OutboundError extends Error {
  constructor(readonly code: string, readonly retryable: boolean) { super(code); }
}
/** Servidor em rede própria pode liberar destinos internos (ex.: ERP na LAN). Padrão: bloqueado. */
export const allowPrivate = () => process.env.WEBHOOK_ALLOW_PRIVATE === "on";

export function checkUrl(raw: string): URL {
  let u: URL;
  try { u = new URL(raw); } catch { throw new OutboundError("invalid_url", false); }
  if (u.username || u.password) throw new OutboundError("url_credentials", false);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && allowPrivate())) throw new OutboundError("https_required", false);
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host) && !allowPrivate() && !isPublicAddress(host)) throw new OutboundError("private_address", false);
  return u;
}

const MAX_BODY = 64 * 1024;

/** O IP é conferido na mesma resolução usada para conectar (sem janela para o DNS mudar no meio). */
function guardedLookup(): net.LookupFunction {
  const open = allowPrivate();
  return (host, opts, cb) => {
    dns.lookup(host, { ...opts, all: true }, (err, list) => {
      if (err) return cb(err, "", 4);
      const ok = open ? list : list.filter((a) => isPublicAddress(a.address));
      if (!ok.length) return cb(new OutboundError("private_address", false) as NodeJS.ErrnoException, "", 4);
      if (opts.all) (cb as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, ok);
      else cb(null, ok[0]!.address, ok[0]!.family);
    });
  };
}

/**
 * POST para um destino cadastrado pela organização. O IP é conferido na mesma resolução usada para conectar
 * (sem janela para o DNS mudar entre a conferência e a conexão) e redirecionamento não é seguido.
 */
export async function safePost(raw: string, body: string, headers: Record<string, string>, timeoutMs = 10_000): Promise<{ status: number; body: string }> {
  const url = checkUrl(raw);
  const lookup = guardedLookup();
  return new Promise((resolve, reject) => {
    const fail = (e: Error) => { clearTimeout(timer); reject(e instanceof OutboundError ? e : new OutboundError((e as NodeJS.ErrnoException).code ?? e.message, true)); };
    const req = (url.protocol === "https:" ? https : http).request(url, {
      method: "POST", lookup, agent: false, headers: { "Content-Type": "application/json", "User-Agent": "AXION-Flow/1", ...headers, "Content-Length": Buffer.byteLength(body) },
    }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      const end = () => { clearTimeout(timer); resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }); };
      // Resposta grande: guarda o começo e encerra; o que importa é o status.
      res.on("data", (c: Buffer) => { size += c.length; if (size > MAX_BODY) { end(); req.destroy(); } else chunks.push(c); });
      res.on("end", end);
      res.on("error", fail);
    });
    // Prazo total, não só de inatividade: servidor que pinga um byte por vez não segura a fila.
    const timer = setTimeout(() => req.destroy(new OutboundError("timeout", true)), timeoutMs);
    req.on("error", fail);
    req.end(body);
  });
}

/** Baixa uma página ou arquivo informado por uma pessoa. Redirecionamentos são seguidos um a um, cada um conferido. */
export async function safeGet(raw: string, maxBytes: number, timeoutMs = 20_000, hops = 3): Promise<{ data: Buffer; contentType: string; url: string }> {
  const url = checkUrl(raw);
  const res = await new Promise<{ status: number; location?: string; data: Buffer; contentType: string }>((resolve, reject) => {
    const fail = (e: Error) => { clearTimeout(timer); reject(e instanceof OutboundError ? e : new OutboundError((e as NodeJS.ErrnoException).code ?? e.message, true)); };
    const req = (url.protocol === "https:" ? https : http).request(url, {
      method: "GET", lookup: guardedLookup(), agent: false, headers: { "User-Agent": "AXION-Knowledge/1", Accept: "text/html,text/plain,application/pdf", "Accept-Encoding": "identity" },
    }, (r) => {
      const chunks: Buffer[] = [];
      let size = 0;
      r.on("data", (c: Buffer) => { size += c.length; if (size > maxBytes) { req.destroy(); fail(new OutboundError("too_large", false)); } else chunks.push(c); });
      r.on("end", () => { clearTimeout(timer); resolve({ status: r.statusCode ?? 0, location: r.headers.location, data: Buffer.concat(chunks), contentType: String(r.headers["content-type"] ?? "") }); });
      r.on("error", fail);
    });
    const timer = setTimeout(() => req.destroy(new OutboundError("timeout", true)), timeoutMs);
    req.on("error", fail);
    req.end();
  });
  if (res.status >= 300 && res.status < 400 && res.location) {
    if (!hops) throw new OutboundError("too_many_redirects", false);
    return safeGet(new URL(res.location, url).toString(), maxBytes, timeoutMs, hops - 1);
  }
  if (res.status !== 200) throw new OutboundError(`http_${res.status}`, res.status >= 500 || res.status === 429);
  return { data: res.data, contentType: res.contentType, url: url.toString() };
}
