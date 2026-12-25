import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import postgres from "postgres";
import { SMTPServer } from "smtp-server";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";

/** Citação com @ e e-mail de saída (ADR-036). */
let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
let worker: { runOnce(): Promise<number> };
const owner = postgres(process.env.DATABASE_URL!, { max: 1 });
const PASS = "senha-muito-segura-123";
type Auth = { Authorization: string };
const bearer = (t: string): Auth => ({ Authorization: `Bearer ${t}` });

const inbox: { to: string; raw: string }[] = [];
let smtpFails = false;
const smtp = new SMTPServer({
  authOptional: true, disabledCommands: ["STARTTLS", "AUTH"],
  onData(stream, session, done) {
    let raw = "";
    stream.on("data", (c) => (raw += c));
    stream.on("end", () => {
      if (smtpFails) return done(new Error("caixa indisponível"));
      inbox.push({ to: session.envelope.rcptTo[0]!.address, raw: raw.replace(/=\r\n/g, "") });
      done();
    });
  },
});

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
  worker = app.get(MailWorker);
  // Fila de rodadas anteriores não entra na conta.
  await owner`DELETE FROM email_outbox`;
});
afterAll(async () => {
  await app?.close(); await owner.end(); smtp.close();
  for (const k of ["SMTP_HOST", "SMTP_PORT", "MAIL_FROM", "MAIL_GROUP_SECONDS"]) delete process.env[k];
});

async function signup(tenantName: string, name: string) {
  const email = `men-${randomUUID()}@test.axion`;
  const r = await request(http).post("/v1/auth/signup").send({ tenantName, name, email, password: PASS }).expect(201);
  const me = await request(http).get("/v1/auth/me").set(bearer(r.body.token)).expect(200);
  return { tenantId: r.body.tenantId as string, auth: bearer(r.body.token), email, id: me.body.identity.id as string };
}
type User = Awaited<ReturnType<typeof signup>>;

describe("Citações com @ e e-mail", () => {
  let admin: User, maria: User, mariaPaula: User, fora: User, cliente: User;
  let ticket = "";
  const post = (body: object) => request(http).post(`/v1/tickets/${ticket}/messages`).set(admin.auth).send(body).expect(201);
  const join = async (u: User, role: string) => {
    await owner`INSERT INTO memberships (tenant_id, identity_id, role) VALUES (${admin.tenantId}, ${u.id}, ${role})`;
    await request(http).post("/v1/auth/select-tenant").set(u.auth).send({ tenantId: admin.tenantId }).expect(200);
  };
  const notices = async (u: User) => (await request(http).get("/v1/notifications").set(u.auth).expect(200)).body.items as { kind: string; link: string; body: string }[];
  const queued = async () => (await owner`SELECT identity_id, status, attempts FROM email_outbox WHERE tenant_id = ${admin.tenantId} AND status <> 'sent'`);

  beforeAll(async () => {
    admin = await signup("Men A", "Ana Admin");
    maria = await signup("Temp", "Maria"); await join(maria, "technician");
    mariaPaula = await signup("Temp", "Maria Paula"); await join(mariaPaula, "technician");
    fora = await signup("Men B", "Fora Daqui");
    cliente = await signup("Temp", "Cliente Contato");
    await owner`INSERT INTO memberships (tenant_id, identity_id, role) VALUES (${admin.tenantId}, ${cliente.id}, 'requester')`;
    const t = await request(http).post("/v1/tickets").set(admin.auth).send({ subject: "Erro <b>na</b> NF-e" }).expect(201);
    ticket = t.body.id;
    await request(http).post(`/v1/tickets/${ticket}/assume`).set(admin.auth).expect(200);
  });

  it("nota interna avisa no app e por e-mail só quem foi citado da equipe", async () => {
    const r = await post({ visibility: "internal", body: "@maria paula, pode olhar? Também @Cliente Contato e @Fora Daqui. Eu: @Ana Admin. x@Maria" });
    expect(r.body.mentioned).toEqual({ names: ["Maria Paula"], email: true });
    expect((await notices(mariaPaula)).filter((n) => n.kind === "mention")).toEqual([expect.objectContaining({ link: `/tickets/${ticket}` })]);
    expect((await notices(maria)).filter((n) => n.kind === "mention")).toEqual([]);
    expect(await worker.runOnce()).toBe(1);
    expect(inbox).toHaveLength(1);
    expect(inbox[0]!.to).toBe(mariaPaula.email);
    expect(inbox[0]!.raw).toContain(`http://axion.test/pt-BR/tickets/${ticket}`);
    expect(inbox[0]!.raw).not.toContain("<b>na</b></p>");
    expect(await worker.runOnce()).toBe(0);
  });

  it("várias citações pendentes viram um e-mail; repetição na mesma mensagem conta uma", async () => {
    inbox.length = 0;
    await post({ visibility: "internal", body: "@Maria e de novo @Maria" });
    await post({ visibility: "public", body: "@Maria vai te atender" });
    expect(await worker.runOnce()).toBe(1);
    expect(inbox).toHaveLength(1);
    expect(inbox[0]!.to).toBe(maria.email);
    expect((await notices(maria)).filter((n) => n.kind === "mention")).toHaveLength(2);
  });

  it("falha no envio não perde o aviso: volta para a fila com espera", async () => {
    inbox.length = 0; smtpFails = true;
    await post({ visibility: "internal", body: "@Maria urgente" });
    expect(await worker.runOnce()).toBe(0);
    expect(await queued()).toEqual([expect.objectContaining({ identity_id: maria.id, status: "pending", attempts: 1 })]);
    smtpFails = false;
    expect(await worker.runOnce()).toBe(0); // ainda esperando
    await owner`UPDATE email_outbox SET run_after = now() WHERE tenant_id = ${admin.tenantId} AND status = 'pending'`;
    expect(await worker.runOnce()).toBe(1);
  });

  it("quem saiu da equipe antes do envio não recebe", async () => {
    inbox.length = 0;
    await post({ visibility: "internal", body: "@Maria Paula" });
    await owner`UPDATE memberships SET deactivated_at = now() WHERE tenant_id = ${admin.tenantId} AND identity_id = ${mariaPaula.id}`;
    expect(await worker.runOnce()).toBe(0);
    expect(inbox).toHaveLength(0);
    await owner`UPDATE memberships SET deactivated_at = NULL WHERE tenant_id = ${admin.tenantId} AND identity_id = ${mariaPaula.id}`;
  });

  it("sem SMTP configurado só o aviso no app é criado", async () => {
    const host = process.env.SMTP_HOST;
    delete process.env.SMTP_HOST;
    try {
      const before = (await owner`SELECT count(*)::int AS n FROM email_outbox`)[0]!.n;
      const r = await post({ visibility: "internal", body: "@Maria sem e-mail" });
      expect(r.body.mentioned).toEqual({ names: ["Maria"], email: false });
      expect((await owner`SELECT count(*)::int AS n FROM email_outbox`)[0]!.n).toBe(before);
    } finally { process.env.SMTP_HOST = host; }
  });

  it("outra organização não enxerga nem altera a fila", async () => {
    const appSql = postgres(process.env.DATABASE_APP_URL!, { max: 1 });
    try {
      const seen = await appSql.begin(async (tx) => {
        await tx`SELECT set_config('app.tenant_id', ${fora.tenantId}, true)`;
        const rows = await tx`SELECT id FROM email_outbox WHERE tenant_id = ${admin.tenantId}`;
        const upd = await tx`UPDATE email_outbox SET status = 'skipped' WHERE tenant_id = ${admin.tenantId}`;
        return rows.length + upd.count;
      });
      expect(seen).toBe(0);
    } finally { await appSql.end(); }
  });
});
