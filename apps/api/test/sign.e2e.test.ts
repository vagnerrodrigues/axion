import { createHash, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { PDFDocument } from "pdf-lib";
import postgres from "postgres";
import { SMTPServer } from "smtp-server";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";

/** AXION Sign: enviar, assinar por link público, concluir e conferir (ADR-055). */
let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
let worker: { runOnce(): Promise<number> };
const owner = postgres(process.env.DATABASE_URL!, { max: 1 });
type Auth = { Authorization: string };
const bearer = (t: string): Auth => ({ Authorization: `Bearer ${t}` });
const inbox: { to: string; raw: string }[] = [];
const smtp = new SMTPServer({
  authOptional: true, disabledCommands: ["STARTTLS", "AUTH"],
  onData(stream, session, done) {
    let raw = "";
    stream.on("data", (c) => (raw += c));
    stream.on("end", () => {
      const text = raw.replace(/=\r\n/g, "").replace(/(=[0-9A-F]{2})+/g, (m) => Buffer.from(m.replaceAll("=", ""), "hex").toString("utf8"));
      inbox.push({ to: session.envelope.rcptTo[0]!.address, raw: text });
      done();
    });
  },
});
const flush = async () => { while ((await worker.runOnce()) > 0); };
const lastTo = (email: string) => inbox.filter((m) => m.to === email).at(-1)!;
const linkToken = (email: string) => /\/sign#([A-Za-z0-9_-]+)/.exec(lastTo(email).raw)![1]!;
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

beforeAll(async () => {
  await new Promise<void>((ok) => smtp.listen(0, "127.0.0.1", ok));
  Object.assign(process.env, {
    SMTP_HOST: "127.0.0.1", SMTP_PORT: String((smtp.server.address() as AddressInfo).port),
    MAIL_FROM: "AXION <axion@test.axion>", MAIL_GROUP_SECONDS: "0", WEB_ORIGIN: "http://axion.test",
  });
  const { createApp } = await import("../dist/app.factory.js");
  const { MailWorker } = await import("../dist/mail/mail.worker.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
  worker = app.get(MailWorker, { strict: false });
  await owner`DELETE FROM email_outbox`;
});
afterAll(async () => {
  await app?.close(); await owner.end(); smtp.close();
  for (const k of ["SMTP_HOST", "SMTP_PORT", "MAIL_FROM", "MAIL_GROUP_SECONDS"]) delete process.env[k];
});

async function signup(tenantName: string) {
  const email = `sg-${randomUUID()}@test.axion`;
  const r = await request(http).post("/v1/auth/signup").send({ tenantName, name: "Dona Admin", email, password: "senha-muito-segura-123" }).expect(201);
  return { tenantId: r.body.tenantId as string, auth: bearer(r.body.token), email };
}

describe("AXION Sign", () => {
  let admin: Awaited<ReturnType<typeof signup>>, other: Awaited<ReturnType<typeof signup>>;
  let pdf: Buffer;
  const ana = `ana-${randomUUID()}@cliente.test`, bia = `bia-${randomUUID()}@cliente.test`;

  beforeAll(async () => {
    admin = await signup("Org Sign");
    other = await signup("Org Alheia");
    const doc = await PDFDocument.create();
    doc.addPage([595, 842]).drawText("Termo de aceite");
    pdf = Buffer.from(await doc.save());
  });

  const upload = (body: Buffer, name = "termo.pdf") =>
    request(http).post(`/v1/sign/documents?name=${name}`).set(admin.auth).set("Content-Type", "application/octet-stream").set("x-file-type", "application/pdf").send(body);
  const send = (id: string, extra: object) => request(http).post(`/v1/sign/documents/${id}/send`).set(admin.auth).send({
    title: "Termo de aceite", sequential: true, requireCode: true,
    signers: [{ name: "Ana Cliente", email: ana }, { name: "Bia Testemunha", email: bia, action: "witness" }], ...extra,
  });
  const doc = async (id: string) => (await request(http).get(`/v1/sign/documents/${id}`).set(admin.auth).expect(200)).body;
  const sign = (token: string, extra: object = {}) => request(http).post(`/v1/public/sign/${token}`)
    .send({ name: "Ana Cliente", accept: true, signatureType: "drawn", signatureData: PNG, ...extra });
  const code = async (token: string, email: string) => {
    await request(http).post(`/v1/public/sign/${token}/code`).expect(200);
    return /c[oó]digo (\d{6})/.exec(lastTo(email).raw)![1]!;
  };

  it("recusa arquivo que não é PDF", async () => {
    await upload(Buffer.from("oi"), "x.pdf").expect(415);
  });

  it("fluxo completo: ordem, código por e-mail, registro, anexo e conferência", async () => {
    const id = (await upload(pdf).expect(201)).body.id as string;
    const sent = await send(id, {}).expect(200);
    expect(sent.body.links).toHaveLength(1); // em ordem: só quem assina primeiro
    await send(id, {}).expect(409);
    await flush();
    const first = linkToken(ana);
    const view = (await request(http).get(`/v1/public/sign/${first}`).expect(200)).body;
    expect(view).toMatchObject({ turn: true, requireCode: true, status: "pending", organization: "Org Sign" });

    await sign(first).expect(400); // sem código
    const good = await code(first, ana);
    await sign(first, { code: good === "000000" ? "111111" : "000000" }).expect(400);
    await request(http).post(`/v1/public/sign/${first}/code`).expect(429);
    await sign(first, { code: good }).expect(200);
    await sign(first, { code: good }).expect(409);

    await flush();
    const second = linkToken(bia);
    await sign(second, { name: "Bia Testemunha", signatureType: "typed", signatureData: "Bia T. 😀", code: await code(second, bia) }).expect(200);

    const done = await doc(id);
    expect(done).toMatchObject({ status: "completed", trailValid: true });
    expect(done.events.map((e: { type: string }) => e.type)).toEqual(expect.arrayContaining(["created", "sent", "viewed", "code_sent", "signed", "completed"]));

    const file = await request(http).get(`/v1/public/sign/${first}/file`).buffer(true).parse((res, cb) => {
      const parts: Buffer[] = [];
      res.on("data", (c: Buffer) => parts.push(c));
      res.on("end", () => cb(null, Buffer.concat(parts)));
    }).expect(200);
    const bytes = file.body as Buffer;
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(done.signedSha256);
    expect((await PDFDocument.load(bytes)).getPageCount()).toBeGreaterThan(1);

    inbox.length = 0;
    await flush();
    expect(inbox.map((m) => m.to).sort()).toEqual([admin.email, ana, bia].sort());
    expect(lastTo(ana).raw).toContain("termo-assinado.pdf");

    const v = (await request(http).get(`/v1/public/sign/verify/${done.verifyCode.toLowerCase()}`).expect(200)).body;
    expect(v).toMatchObject({ status: "completed", signedSha256: done.signedSha256, trailValid: true });
    expect(JSON.stringify(v)).not.toContain(ana);
  });

  it("recusa encerra o documento; cancelado e prazo vencido não assinam", async () => {
    const make = async (extra: object) => {
      const id = (await upload(pdf).expect(201)).body.id as string;
      const r = await send(id, { sequential: false, requireCode: false, ...extra }).expect(200);
      return { id, token: r.body.links[0].token as string };
    };
    const a = await make({});
    await request(http).post(`/v1/public/sign/${a.token}/refuse`).send({ reason: "cláusula errada" }).expect(200);
    expect((await doc(a.id)).status).toBe("refused");
    await sign(a.token).expect(409);

    const b = await make({});
    await request(http).post(`/v1/sign/documents/${b.id}/cancel`).set(admin.auth).expect(200);
    await sign(b.token).expect(409);
    await request(http).delete(`/v1/sign/documents/${b.id}`).set(admin.auth).expect(409);

    const c = await make({ deadlineAt: new Date(Date.now() + 3600_000).toISOString() });
    await owner`UPDATE sign_documents SET deadline_at = now() - interval '1 minute' WHERE id = ${c.id}`;
    await sign(c.token).expect(410);
    expect((await doc(c.id)).status).toBe("expired");
  });

  it("link novo invalida o anterior; rascunho pode ser apagado", async () => {
    const id = (await upload(pdf).expect(201)).body.id as string;
    const r = await send(id, { requireCode: false }).expect(200);
    const { signerId, token } = r.body.links[0];
    const fresh = (await request(http).post(`/v1/sign/documents/${id}/signers/${signerId}/link`).set(admin.auth).expect(200)).body.token;
    await request(http).get(`/v1/public/sign/${token}`).expect(404);
    await request(http).get(`/v1/public/sign/${fresh}`).expect(200);
    const draft = (await upload(pdf).expect(201)).body.id as string;
    await request(http).delete(`/v1/sign/documents/${draft}`).set(admin.auth).expect(204);
  });

  it("outra organização não vê nem mexe", async () => {
    const id = (await upload(pdf).expect(201)).body.id as string;
    await request(http).get(`/v1/sign/documents/${id}`).set(other.auth).expect(404);
    await request(http).get(`/v1/sign/documents/${id}/file`).set(other.auth).expect(404);
    expect((await request(http).get("/v1/sign/documents").set(other.auth).expect(200)).body.items).toEqual([]);
  });
});
