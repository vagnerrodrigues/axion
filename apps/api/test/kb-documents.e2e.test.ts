import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import postgres from "postgres";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";

let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
let worker: { runOnce(): Promise<number> };
let dir = "", site: Server, siteUrl = "", page = "<html><head><title>x</title></head><body><nav>menu</nav><h1>Manual do ramal</h1><p>Reinicie o softphone &amp; aguarde.</p></body></html>";
const owner = postgres(process.env.DATABASE_URL!, { max: 1 });
interface Session { tenantId: string; auth: { Authorization: string } }

async function signup(tenantName: string): Promise<Session> {
  const r = await request(http).post("/v1/auth/signup")
    .send({ tenantName, name: "Admin", email: `kd-${randomUUID()}@test.axion`, password: "senha-muito-segura-123" }).expect(201);
  return { tenantId: r.body.tenantId, auth: { Authorization: `Bearer ${r.body.token}` } };
}
const send = (s: Session, path: string, name: string, data: Buffer, status = 201) => request(http)
  .post(`/v1/kb/documents${path}`).query({ name }).set(s.auth).set("Content-Type", "application/octet-stream").send(data).expect(status);
const doc = (s: Session, id: string) => request(http).get(`/v1/kb/documents/${id}`).set(s.auth).expect(200).then((r) => r.body);
const act = (s: Session, path: string, status = 204) => request(http).post(`/v1/kb/documents/${path}`).set(s.auth).expect(status);
const search = (s: Session, q: string) => request(http).get("/v1/kb/search").query({ q }).set(s.auth).expect(200).then((r) => r.body.items as { id: string; title: string }[]);
async function drain() { while (await worker.runOnce()); }

/** Zip mínimo (o leitor não confere CRC). */
function zip(files: Record<string, string>) {
  const locals: Buffer[] = [], central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = deflateRawSync(Buffer.from(content)), n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(data.length, 18); local.writeUInt16LE(n.length, 26);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0); head.writeUInt16LE(8, 10); head.writeUInt32LE(data.length, 20); head.writeUInt16LE(n.length, 28); head.writeUInt32LE(offset, 42);
    locals.push(local, n, data); central.push(head, n);
    offset += 30 + n.length + data.length;
  }
  const dirBuf = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(dirBuf.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dirBuf, end]);
}

function pdf(text: string) {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  let out = "%PDF-1.4\n";
  const at = objects.map((o, i) => { const x = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return x; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((a) => `${String(a).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out);
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "kbdocs-"));
  process.env.ATTACHMENTS_DIR = dir;
  site = createServer((req, res) => {
    if (req.url === "/antigo") return res.writeHead(302, { location: "/manual" }).end();
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page);
  });
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  siteUrl = `http://127.0.0.1:${(site.address() as { port: number }).port}`;
  const { createApp } = await import("../dist/app.factory.js");
  const { KbDocumentWorker } = await import("../dist/kb/documents.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
  worker = app.get(KbDocumentWorker);
});
afterAll(async () => { await app?.close(); await owner.end(); site?.close(); await rm(dir, { recursive: true, force: true }); delete process.env.WEBHOOK_ALLOW_PRIVATE; });

describe("documentos de conhecimento", () => {
  it("envia, processa, só responde depois de publicar, versiona, restaura e exclui", async () => {
    const [A, B] = [await signup("Docs A"), await signup("Docs B")];
    const first = Buffer.from("Certificado digital A1\nPara renovar o certificado, importe o arquivo pfx no servidor fiscal.");
    const { id } = (await send(A, "/upload", "certificado.txt", first)).body as { id: string };
    expect((await doc(A, id)).status).toBe("queued");
    expect((await send(A, "/upload", "copia.txt", first, 409)).body.code).toBe("duplicate_document");
    expect((await send(A, "/upload", "virus.exe", Buffer.from("MZ"), 400)).body.code).toBe("unsupported_type");
    await drain();
    expect(await doc(A, id)).toMatchObject({ status: "ready", version: 1, articleId: null, title: "certificado" });
    expect(await search(A, "renovar certificado")).toEqual([]);

    await act(A, `${id}/publish`);
    const published = await doc(A, id);
    expect(published).toMatchObject({ articleStatus: "published", publishedVersion: 1 });
    expect((await search(A, "renovar certificado")).map((h) => h.id)).toEqual([published.articleId]);
    expect(await search(B, "renovar certificado")).toEqual([]);
    // O artigo do documento não se edita pela base: perderia a ligação com as versões.
    expect((await request(http).patch(`/v1/kb/articles/${published.articleId}`).set(A.auth).send({ notes: "outro" }).expect(409)).body.code).toBe("managed_by_document");

    // Outra organização não vê, não publica, não apaga.
    await request(http).get(`/v1/kb/documents/${id}`).set(B.auth).expect(404);
    await act(B, `${id}/publish`, 404);
    await request(http).delete(`/v1/kb/documents/${id}`).set(B.auth).expect(404);
    expect((await request(http).get("/v1/kb/documents").set(B.auth).expect(200)).body.items).toEqual([]);

    // Versão nova: o publicado continua valendo até publicar de novo.
    await send(A, `/${id}/file`, "certificado-v2.txt", Buffer.from("Para renovar o certificado, chame o time fiscal."), 204);
    await drain();
    expect(await doc(A, id)).toMatchObject({ version: 2, publishedVersion: 1 });
    expect((await search(A, "arquivo pfx servidor")).length).toBe(1);
    await act(A, `${id}/publish`);
    expect(await search(A, "arquivo pfx servidor")).toEqual([]);

    await act(A, `${id}/versions/1/restore`);
    expect(await doc(A, id)).toMatchObject({ version: 3, publishedVersion: 2, status: "ready" });
    expect((await doc(A, id)).content).toContain("arquivo pfx");

    // Vencido sai da busca, mas continua guardado.
    await act(A, `${id}/publish`);
    await request(http).patch(`/v1/kb/documents/${id}`).set(A.auth).send({ validUntil: "2020-01-01" }).expect(204);
    expect(await doc(A, id)).toMatchObject({ expired: true });
    expect(await search(A, "renovar certificado")).toEqual([]);

    await request(http).delete(`/v1/kb/documents/${id}`).set(A.auth).expect(204);
    expect((await request(http).get("/v1/kb/articles").set(A.auth).expect(200)).body).toEqual([]);
    const audit = await owner`SELECT action FROM audit_events WHERE tenant_id = ${A.tenantId} AND target_type = 'kb_document'`;
    expect(new Set(audit.map((a) => a.action))).toEqual(new Set(["kb.document_uploaded", "kb.document_replaced", "kb.document_published", "kb.document_restored", "kb.document_updated", "kb.document_deleted"]));
  });

  it("lê PDF, DOCX e XLSX; arquivo sem texto ou corrompido fica como falha com motivo", async () => {
    const A = await signup("Docs formatos");
    const files: [string, Buffer][] = [
      ["a.pdf", pdf("Liberar porta 443 no firewall")],
      ["b.docx", zip({ "word/document.xml": "<w:document><w:body><w:p><w:r><w:t>Primeiro passo</w:t></w:r></w:p><w:p><w:r><w:t>Segundo &amp; último</w:t></w:r></w:p></w:body></w:document>" })],
      ["c.xlsx", zip({ "xl/workbook.xml": '<workbook><sheets><sheet name="Ramais" sheetId="1"/></sheets></workbook>', "xl/sharedStrings.xml": "<sst><si><t>Financeiro</t></si></sst>", "xl/worksheets/sheet1.xml": '<worksheet><sheetData><row><c t="s"><v>0</v></c><c><v>204</v></c></row></sheetData></worksheet>' })],
      ["vazio.pdf", pdf("")],
      ["ruim.docx", zip({ "outro.xml": "x" })],
    ];
    const ids: string[] = [];
    for (const [name, data] of files) ids.push(((await send(A, "/upload", name, data)).body as { id: string }).id);
    await drain();
    const [a, b, c, empty, bad] = await Promise.all(ids.map((id) => doc(A, id)));
    expect(a.content).toContain("Liberar porta 443 no firewall");
    expect(b.content).toBe("Primeiro passo\nSegundo & último");
    expect(c.content).toBe("## Ramais\nFinanceiro | 204");
    expect(empty).toMatchObject({ status: "failed", error: "no_text" });
    expect(bad).toMatchObject({ status: "failed", error: "corrupt_file" });
    expect((await act(A, `${ids[3]}/publish`, 409)).body.code).toBe("not_ready");
  });

  it("endereço: recusa rede interna por padrão; liberado, segue redirecionamento e guarda só o texto", async () => {
    const A = await signup("Docs url");
    const add = (url: string, status: number) => request(http).post("/v1/kb/documents/url").set(A.auth).send({ url }).expect(status);
    expect((await add(`${siteUrl}/manual`, 400)).body.code).toBe("https_required");
    expect((await add("https://127.0.0.1/x", 400)).body.code).toBe("private_address");
    expect((await add("file:///etc/passwd", 400)).body.code).toBe("https_required");
    process.env.WEBHOOK_ALLOW_PRIVATE = "on";
    const { id } = (await add(`${siteUrl}/antigo`, 201)).body as { id: string };
    await drain();
    const d = await doc(A, id);
    expect(d.content).toContain("Manual do ramal");
    expect(d.content).toContain("Reinicie o softphone & aguarde.");
    expect(d.content).not.toContain("menu");
    // Buscar de novo sem mudança não cria versão.
    await act(A, `${id}/refresh`);
    await drain();
    expect((await doc(A, id)).version).toBe(1);
    page = "<p>Ramal novo: disque 9.</p>";
    await act(A, `${id}/refresh`);
    await drain();
    expect((await doc(A, id)).version).toBe(2);
    delete process.env.WEBHOOK_ALLOW_PRIVATE;
  });

  it("só quem publica mexe em documentos", async () => {
    const A = await signup("Docs papéis");
    await owner`UPDATE memberships SET role = 'technician' WHERE tenant_id = ${A.tenantId}`;
    await request(http).get("/v1/kb/documents").set(A.auth).expect(403);
    await send(A, "/upload", "a.txt", Buffer.from("x"), 403);
  });
});

describe("exemplos de atendimento", () => {
  it("cria, versiona, restaura, entra na conversa só quando parecido e não vaza entre organizações", async () => {
    const [A, B] = [await signup("Exemplos A"), await signup("Exemplos B")];
    const body = { name: "Nota rejeitada", question: "Minha nota fiscal foi rejeitada pela SEFAZ", expectedAnswer: "Peça o código da rejeição.", audience: "staff" };
    const { id } = (await request(http).post("/v1/ai/center/examples").set(A.auth).send(body).expect(201)).body as { id: string };
    await request(http).patch(`/v1/ai/center/examples/${id}`).set(A.auth).send({ expectedAnswer: "Peça o XML." }).expect(204);
    let versions = (await request(http).get(`/v1/ai/center/examples/${id}/versions`).set(A.auth).expect(200)).body as { version: number }[];
    expect(versions.map((v) => v.version)).toEqual([2, 1]);
    await request(http).post(`/v1/ai/center/examples/${id}/versions/1/restore`).set(A.auth).expect(204);
    const [item] = (await request(http).get("/v1/ai/center/examples").set(A.auth).expect(200)).body.items;
    expect(item).toMatchObject({ expectedAnswer: "Peça o código da rejeição.", version: 3 });

    expect((await request(http).get("/v1/ai/center/examples").set(B.auth).expect(200)).body.items).toEqual([]);
    await request(http).patch(`/v1/ai/center/examples/${id}`).set(B.auth).send({ active: false }).expect(404);
    await request(http).post(`/v1/ai/center/examples/${id}/versions/1/restore`).set(B.auth).expect(404);
    versions = (await request(http).get(`/v1/ai/center/examples/${id}/versions`).set(B.auth).expect(200)).body;
    expect(versions).toEqual([]);

    const { relevantExamples, examplesBlock } = await import("../dist/ai/center/examples.js");
    const { createDb, withContext } = await import("@axion/db");
    const { db, close } = createDb(process.env.DATABASE_APP_URL!, { max: 1 });
    const pick = (q: string, who: "staff" | "portal", tenantId = A.tenantId) => withContext(db, { tenantId }, (tx) => relevantExamples(tx, q, who));
    expect((await pick("a nota fiscal voltou rejeitada", "staff")).map((e) => e.name)).toEqual(["Nota rejeitada"]);
    expect(await pick("a nota fiscal voltou rejeitada", "portal")).toEqual([]);
    expect(await pick("a impressora não liga", "staff")).toEqual([]);
    expect(await pick("a nota fiscal voltou rejeitada", "staff", B.tenantId)).toEqual([]);
    expect(examplesBlock(await pick("nota rejeitada", "staff"))).toContain("Peça o código da rejeição.");
    await close();

    await request(http).delete(`/v1/ai/center/examples/${id}`).set(A.auth).expect(204);
    const history = (await request(http).get("/v1/ai/center/governance").set(A.auth).expect(200)).body.history.map((h: { action: string }) => h.action);
    expect(history).toEqual(["ai.example_deleted", "ai.example_restored", "ai.example_updated", "ai.example_created"]);
  });
});
