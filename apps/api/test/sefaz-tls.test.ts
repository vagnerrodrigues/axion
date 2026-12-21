import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import tls from "node:tls";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BUNDLED_INTERMEDIATES, ISRG_ROOT_YR_BY_X1 } from "../dist/ops/ca-bundle.js";
import { httpsGet, resetLearnedChains } from "../dist/ops/https-fetch.js";

// Cadeia só de teste (gerada com openssl): raiz → intermediário → folha "localhost".
// O AIA da folha e do intermediário aponta para http://127.0.0.1:18631/.
const f = (n: string) => readFileSync(new URL(`./fixtures/tls/${n}`, import.meta.url));
const ROOT = f("root.pem").toString();
const AIA_PORT = 18631;

let server: https.Server;
let aia: http.Server | null = null;
let aiaHits = 0;
let url = "";

function startAia() {
  return new Promise<void>((resolve) => {
    aia = http.createServer((req, res) => {
      aiaHits++;
      const file = req.url === "/intermediate.der" ? "intermediate.der" : req.url === "/root.der" ? "root.der" : null;
      if (!file) { res.writeHead(404).end(); return; }
      res.writeHead(200, { "Content-Type": "application/pkix-cert" }).end(f(file));
    }).listen(AIA_PORT, "127.0.0.1", () => resolve());
  });
}
const stopAia = () => new Promise<void>((r) => (aia ? aia.close(() => { aia = null; r(); }) : r()));

beforeAll(async () => {
  // O servidor manda só o certificado final, sem o intermediário (como portais mal configurados).
  server = https.createServer({ key: f("leaf.key"), cert: f("leaf.pem") }, (_req, res) => res.end("ok"));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  url = `https://localhost:${(server.address() as AddressInfo).port}/`;
});
afterAll(async () => { await stopAia(); await new Promise<void>((r) => server.close(() => r())); });
beforeEach(() => { resetLearnedChains(); aiaHits = 0; });

describe("HTTPS com cadeia incompleta (verificação sempre ligada)", () => {
  it("sem o intermediário e sem AIA alcançável: falha com o código do Node", async () => {
    await stopAia();
    const err = await httpsGet(url, { roots: [ROOT], timeoutMs: 3000 }).catch((e: Error) => e);
    expect(String((err as Error).message)).toMatch(/UNABLE_TO_(GET_ISSUER_CERT_LOCALLY|VERIFY_LEAF_SIGNATURE)/);
  });

  it("completa a cadeia pelo AIA, confere assinaturas e guarda o intermediário aprendido", async () => {
    await startAia();
    expect((await httpsGet(url, { roots: [ROOT], timeoutMs: 3000 })).body).toBe("ok");
    expect(aiaHits).toBe(2); // intermediário + raiz (a raiz não é usada como confiança)
    expect((await httpsGet(url, { roots: [ROOT], timeoutMs: 3000 })).body).toBe("ok");
    expect(aiaHits).toBe(2);
    await stopAia();
  });

  it("raiz que não é confiável continua recusada, mesmo vinda pelo AIA", async () => {
    await startAia();
    await expect(httpsGet(url, { timeoutMs: 3000 })).rejects.toThrow(); // raízes padrão do Node: não conhecem a raiz de teste
    await stopAia();
  });

  it("intermediário embutido dispensa o AIA", async () => {
    await stopAia();
    const res = await httpsGet(url, { roots: [ROOT], intermediates: [f("intermediate.pem").toString()], timeoutMs: 3000 });
    expect(res.status).toBe(200);
  });
});

describe("intermediário embutido do Let's Encrypt (Root YR cruzado pela ISRG Root X1)", () => {
  it("é o certificado oficial e fecha cadeia com uma raiz do Node", () => {
    const c = new X509Certificate(ISRG_ROOT_YR_BY_X1);
    expect(c.fingerprint256).toBe("07:26:39:D0:B1:40:D5:BF:FA:E1:6A:D9:C3:F6:CC:60:86:04:06:21:F5:1E:E6:1A:6D:46:A8:91:5C:07:CF:76");
    expect(c.subject).toContain("CN=Root YR");
    expect(c.checkIssued(c)).toBe(false); // não é raiz: não adiciona confiança
    const x1 = tls.rootCertificates.map((p) => new X509Certificate(p)).find((r) => c.checkIssued(r));
    expect(x1?.subject).toContain("CN=ISRG Root X1");
    expect(c.verify(x1!.publicKey)).toBe(true);
    expect(BUNDLED_INTERMEDIATES).toContain(ISRG_ROOT_YR_BY_X1);
  });
});
