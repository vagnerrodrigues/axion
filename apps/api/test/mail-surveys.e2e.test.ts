import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import postgres from "postgres";
import { SMTPServer } from "smtp-server";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";

/** E-mails da plataforma, templates editáveis e pesquisas CSAT/NPS (ADR-049). */
let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
let worker: { runOnce(): Promise<number> };
let surveyService: { runNps(): Promise<number> };
const owner = postgres(process.env.DATABASE_URL!, { max: 1 });
const PASS = "senha-muito-segura-123";
type Auth = { Authorization: string };
const bearer = (t: string): Auth => ({ Authorization: `Bearer ${t}` });

const inbox: { to: string; raw: string }[] = [];
const smtp = new SMTPServer({
  authOptional: true, disabledCommands: ["STARTTLS", "AUTH"],
  onData(stream, session, done) {
    let raw = "";
    stream.on("data", (c) => (raw += c));
    stream.on("end", () => {
      // Corpo em quoted-printable: desfaz o suficiente para procurar links e acentos.
      const text = raw.replace(/=\r\n/g, "").replace(/(=[0-9A-F]{2})+/g, (m) => Buffer.from(m.replaceAll("=", ""), "hex").toString("utf8"));
      inbox.push({ to: session.envelope.rcptTo[0]!.address, raw: text });
      done();
    });
  },
});
const to = (email: string) => inbox.filter((m) => m.to === email);
const flush = async () => { inbox.length = 0; while ((await worker.runOnce()) > 0); };
const tokenIn = (raw: string, page: string) => new RegExp(`/${page}#([A-Za-z0-9_-]+)`).exec(raw)![1]!;

beforeAll(async () => {
  await new Promise<void>((ok) => smtp.listen(0, "127.0.0.1", ok));
  Object.assign(process.env, {
    SMTP_HOST: "127.0.0.1", SMTP_PORT: String((smtp.server.address() as AddressInfo).port),
    MAIL_FROM: "AXION <axion@test.axion>", MAIL_GROUP_SECONDS: "0", WEB_ORIGIN: "http://axion.test",
  });
  const { createApp } = await import("../dist/app.factory.js");
  const { MailWorker } = await import("../dist/mail/mail.worker.js");
  const { SurveysService } = await import("../dist/surveys/surveys.module.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
  worker = app.get(MailWorker, { strict: false });
  surveyService = app.get(SurveysService, { strict: false });
  await owner`DELETE FROM email_outbox`;
});
afterAll(async () => {
  await app?.close(); await owner.end(); smtp.close();
  for (const k of ["SMTP_HOST", "SMTP_PORT", "MAIL_FROM", "MAIL_GROUP_SECONDS"]) delete process.env[k];
});

async function signup(tenantName: string, name: string) {
  const email = `ms-${randomUUID()}@test.axion`;
  const r = await request(http).post("/v1/auth/signup").send({ tenantName, name, email, password: PASS }).expect(201);
  const me = await request(http).get("/v1/auth/me").set(bearer(r.body.token)).expect(200);
  return { tenantId: r.body.tenantId as string, auth: bearer(r.body.token), email, id: me.body.identity.id as string };
}

describe("E-mails, templates e pesquisas", () => {
  let admin: Awaited<ReturnType<typeof signup>>, other: Awaited<ReturnType<typeof signup>>;
  let org = "", ana = "", anaAuth: Auth;
  const anaEmail = `ana-${randomUUID()}@cliente.test`;
  const bia = `bia-${randomUUID()}@cliente.test`;
  let biaContact = "";

  const contact = async (name: string, email: string) =>
    (await request(http).post(`/v1/clients/${org}/contacts`).set(admin.auth).send({ name, email }).expect(201)).body.id as string;
  const closeTicket = async (contactId: string, subject: string) => {
    const t = await request(http).post("/v1/tickets").set(admin.auth).send({ subject, contactId }).expect(201);
    await request(http).post(`/v1/tickets/${t.body.id}/assume`).set(admin.auth).expect(200);
    const cur = await request(http).get(`/v1/tickets/${t.body.id}`).set(admin.auth).expect(200);
    await request(http).patch(`/v1/tickets/${t.body.id}`).set(admin.auth).send({ version: cur.body.version, status: "closed" }).expect(200);
    return t.body.id as string;
  };
  const settings = (extra: object) => request(http).put("/v1/email/settings").set(admin.auth).send({
    disabledEvents: [], csatEnabled: true, csatOn: "closed", csatExpiryDays: 14, npsEnabled: false, npsEveryDays: 90, minIntervalDays: 0, ...extra,
  }).expect(200);

  beforeAll(async () => {
    admin = await signup("Org Mail", "Ana Admin");
    other = await signup("Org Outra", "Otto");
    org = (await request(http).post("/v1/clients").set(admin.auth).send({ name: "Cliente SA" }).expect(201)).body.id;
    await settings({});
  });

  it("convite sai por e-mail com o link, e o segredo não fica na fila", async () => {
    ana = await contact("Ana Cliente", anaEmail);
    const r = await request(http).post(`/v1/contacts/${ana}/portal-invite`).set(admin.auth).expect(201);
    expect(r.body.emailed).toBe(true);
    await flush();
    expect(to(anaEmail)).toHaveLength(1);
    expect(to(anaEmail)[0]!.raw).toContain(`http://axion.test/pt-BR/invite#${r.body.token}`);
    const [row] = await owner`SELECT data, status FROM email_outbox WHERE kind = 'invitation' AND to_email = ${anaEmail}`;
    expect(row).toMatchObject({ status: "sent" });
    expect(row!.data).not.toHaveProperty("token");
    const acc = await request(http).post(`/v1/auth/invitations/${r.body.token}/accept`).send({ name: "Ana Cliente", password: PASS, locale: "pt-BR" }).expect(201);
    anaAuth = bearer(acc.body.token);
  });

  it("esqueci a senha: envia o link, responde igual para quem não existe e não repete em seguida", async () => {
    const ask = (email: string) => request(http).post("/v1/auth/password-reset").send({ email }).expect(200);
    expect((await ask(`ninguem-${randomUUID()}@test.axion`)).body).toEqual({ emailEnabled: true });
    expect((await ask(other.email)).body).toEqual({ emailEnabled: true });
    await ask(other.email);
    await flush();
    expect(to(other.email)).toHaveLength(1);
    const token = tokenIn(to(other.email)[0]!.raw, "pt-BR/reset");
    await request(http).post(`/v1/auth/password-reset/${token}`).send({ newPassword: "outra-senha-muito-segura" }).expect(204);
    await request(http).post("/v1/auth/login").send({ email: other.email, password: "outra-senha-muito-segura" }).expect(200);
    other.auth = bearer((await request(http).post("/v1/auth/login").send({ email: other.email, password: "outra-senha-muito-segura" })).body.token);
  });

  it("template: valida variáveis, personaliza, pré-visualiza, escapa HTML, restaura e não vaza entre organizações", async () => {
    const url = "/v1/email/templates/ticket_opened/pt-BR";
    await request(http).put(url).set(admin.auth).send({ subject: "{{senha}}", body: "x" }).expect(400, { code: "unknown_variable", variables: ["senha"] });
    await request(http).put("/v1/email/templates/survey_csat/pt-BR").set(admin.auth).send({ subject: "a", body: "sem link" }).expect(400);
    const preview = await request(http).post(`${url}/preview`).set(admin.auth)
      .send({ subject: "Abrimos #{{number}}", body: "<script>oi</script>\n\n{{link}}" }).expect(200);
    expect(preview.body.subject).toBe("Abrimos #1042");
    expect(preview.body.html).not.toContain("<script>");
    expect(preview.body.html).toContain("<a href=");
    await request(http).put(url).set(admin.auth).send({ subject: "Recebemos seu pedido #{{number}}", body: "Oi {{name}}, {{subject}}" }).expect(200);
    const theirs = await request(http).get("/v1/email/templates?locale=pt-BR").set(other.auth).expect(200);
    expect(theirs.body.items.find((i: { event: string }) => i.event === "ticket_opened").custom).toBe(false);

    biaContact = await contact("Bia", bia);
    await request(http).post("/v1/tickets").set(admin.auth).send({ subject: "Nota fiscal", contactId: biaContact }).expect(201);
    await flush();
    expect(to(bia)).toHaveLength(1);
    expect(to(bia)[0]!.raw).toContain("Recebemos seu pedido #");
    expect(to(bia)[0]!.raw).toContain("Oi Bia, Nota fiscal");
    expect((await request(http).delete(url).set(admin.auth).expect(200)).body.custom).toBe(false);
  });

  it("chamado novo avisa a equipe; contato sem portal recebe a resposta pública e nunca a nota interna", async () => {
    const tec = await signup("Temp", "Tec");
    await owner`INSERT INTO memberships (tenant_id, identity_id, role) VALUES (${admin.tenantId}, ${tec.id}, 'manager')`;
    const t = await request(http).post("/v1/tickets").set(admin.auth).send({ subject: "Impressora", contactId: biaContact }).expect(201);
    await flush();
    expect(to(tec.email)[0]!.raw).toContain(`http://axion.test/pt-BR/tickets/${t.body.id}`);
    expect(to(admin.email)).toHaveLength(0);
    await request(http).post(`/v1/tickets/${t.body.id}/assume`).set(admin.auth).expect(200);
    await request(http).post(`/v1/tickets/${t.body.id}/messages`).set(admin.auth).send({ visibility: "internal", body: "segredo interno" }).expect(201);
    await request(http).post(`/v1/tickets/${t.body.id}/messages`).set(admin.auth).send({ visibility: "public", body: "Já resolvemos" }).expect(201);
    await flush();
    expect(to(bia)).toHaveLength(1);
    expect(to(bia)[0]!.raw).toContain("Já resolvemos");
    expect(to(bia)[0]!.raw).not.toContain("segredo interno");
    expect(to(bia)[0]!.raw).not.toContain("/portal/");
  });

  it("CSAT: fechar envia link de uso único, a nota vai para o chamado e reabrir não repete", async () => {
    const id = await closeTicket(biaContact, "Acesso ao SAP");
    await flush();
    const mail = to(bia).find((m) => m.raw.includes("/survey#"))!;
    const token = tokenIn(mail.raw, "pt-BR/survey");
    const info = await request(http).get(`/v1/public/surveys/${token}`).expect(200);
    expect(info.body).toMatchObject({ kind: "csat", state: "open", organization: "Org Mail" });
    await request(http).post(`/v1/public/surveys/${token}`).send({ score: 9 }).expect(409);
    await request(http).post(`/v1/public/surveys/${token}`).send({ score: 5, comment: "Ótimo" }).expect(200);
    await request(http).post(`/v1/public/surveys/${token}`).send({ score: 1 }).expect(409);
    const t = await request(http).get(`/v1/tickets/${id}`).set(admin.auth).expect(200);
    expect(t.body).toMatchObject({ csatScore: 5, csatComment: "Ótimo" });

    const reopened = await request(http).patch(`/v1/tickets/${id}`).set(admin.auth).send({ version: t.body.version, status: "open" }).expect(200);
    await request(http).patch(`/v1/tickets/${id}`).set(admin.auth).send({ version: reopened.body.version, status: "closed" }).expect(200);
    const list = await request(http).get(`/v1/surveys?ticketId=${id}`).set(admin.auth).expect(200);
    expect(list.body.items).toEqual([expect.objectContaining({ score: 5, contactName: "Bia", technicianName: "Ana Admin", clientName: "Cliente SA" })]);
    await request(http).get(`/v1/surveys?ticketId=${id}`).set(other.auth).expect(200, { items: [] });
  });

  it("CSAT sai na hora em todo chamado, sem esperar o intervalo mínimo", async () => {
    await settings({ minIntervalDays: 7 });
    await closeTicket(ana, "Primeiro");
    await flush();
    expect(to(anaEmail).filter((m) => m.raw.includes("/survey#"))).toHaveLength(1);
    const second = await closeTicket(ana, "Segundo");
    await flush();
    expect(to(anaEmail).filter((m) => m.raw.includes("/survey#"))).toHaveLength(1);
    const pending = await request(http).get(`/v1/portal/surveys?ticketId=${second}`).set(anaAuth).expect(200);
    expect(pending.body.items).toHaveLength(1);
    await request(http).post(`/v1/portal/surveys/${pending.body.items[0].id}`).set(anaAuth).send({ score: 2, comment: "Demorou" }).expect(200);
    await request(http).post(`/v1/portal/surveys/${pending.body.items[0].id}`).set(anaAuth).send({ score: 5 }).expect(409);
    await settings({});
  });

  it("NPS: periódico por cliente, sem repetir no período, e o resumo calcula CSAT e NPS", async () => {
    expect(await surveyService.runNps()).toBe(0);
    await settings({ npsEnabled: true });
    expect(await surveyService.runNps()).toBeGreaterThanOrEqual(2);
    expect(await surveyService.runNps()).toBe(0);
    await flush();
    const token = tokenIn(to(bia)[0]!.raw, "pt-BR/survey");
    await request(http).post(`/v1/public/surveys/${token}`).send({ score: 10 }).expect(200);
    const s = await request(http).get("/v1/surveys/summary").set(admin.auth).expect(200);
    expect(s.body.csat).toMatchObject({ answered: 2, average: 3.5, satisfied: 50 });
    expect(s.body.nps).toMatchObject({ answered: 1, promoters: 1, score: 100 });
    expect(s.body.byClient).toEqual([expect.objectContaining({ name: "Cliente SA" })]);
    expect(s.body.byTechnician).toEqual([expect.objectContaining({ name: "Ana Admin" })]);
    // Quem acabou de responder não recebe outro nem no envio manual antes de a anterior sair do ar.
    const manual = await request(http).post("/v1/surveys/nps").set(admin.auth).send({ clientOrgId: org }).expect(200);
    expect(manual.body.created).toBe(1);
  });

  it("evento desligado não envia", async () => {
    await settings({ disabledEvents: ["ticket_opened", "contact_email"] });
    await request(http).post("/v1/tickets").set(admin.auth).send({ subject: "Silêncio", contactId: biaContact }).expect(201);
    await flush();
    expect(to(bia).filter((m) => !m.raw.includes("/survey#"))).toHaveLength(0);
    await settings({});
  });
});
