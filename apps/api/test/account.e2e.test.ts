import { randomUUID } from "node:crypto";
import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";

let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
let store = "";
const PASS = "senha-muito-segura-123";
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

beforeAll(async () => {
  store = await mkdtemp(join(tmpdir(), "axion-acc-"));
  process.env.ATTACHMENTS_DIR = store;
  const { createApp } = await import("../dist/app.factory.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
});
afterAll(async () => { delete process.env.SMTP_HOST; delete process.env.MAIL_FROM; await app?.close(); });

/** PNG só com o cabeçalho: o servidor lê tipo e dimensões dele. */
function png(width: number, height: number) {
  const b = Buffer.alloc(40);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(b);
  b.write("IHDR", 12);
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}
const put = (who: Record<string, string>, data: Buffer) =>
  request(http).post("/v1/account/avatar").set(who).set("Content-Type", "application/octet-stream").send(data);

describe("Conta, preferências e avisos do solicitante", () => {
  let A: Record<string, string>, C: Record<string, string>;
  let contact = "", anaEmail = "";

  const ticket = async (subject: string) => (await request(http).post("/v1/tickets").set(A).send({ subject, contactId: contact }).expect(201)).body.id as string;
  const notices = async () => (await request(http).get("/v1/notifications").set(C).expect(200)).body as { unread: number; items: { kind: string; link: string; body: string | null; data: { status?: string } }[] };

  beforeAll(async () => {
    const s = await request(http).post("/v1/auth/signup").send({ tenantName: "Prestador Conta", name: "Admin", email: `acc-${randomUUID()}@test.axion`, password: PASS }).expect(201);
    A = bearer(s.body.token);
    const org = (await request(http).post("/v1/clients").set(A).send({ name: "Acme Ltda" }).expect(201)).body.id;
    anaEmail = `ana-${randomUUID()}@acme.com`;
    contact = (await request(http).post(`/v1/clients/${org}/contacts`).set(A).send({ name: "Ana Souza", email: anaEmail, jobTitle: "Compradora" }).expect(201)).body.id;
    const inv = await request(http).post(`/v1/contacts/${contact}/portal-invite`).set(A).expect(201);
    C = bearer((await request(http).post(`/v1/auth/invitations/${inv.body.token}/accept`).send({ name: "Ana Souza", password: PASS }).expect(201)).body.token);
  });

  it("mostra a ficha com os dados corporativos e os padrões", async () => {
    const r = (await request(http).get("/v1/account").set(C).expect(200)).body;
    expect(r).toMatchObject({ name: "Ana Souza", email: anaEmail, theme: "dark", emailAvailable: false, contact: { jobTitle: "Compradora", clientName: "Acme Ltda", phone: null } });
    expect(r.notifications).toEqual({ opened: { portal: true, email: false }, reply: { portal: true, email: false }, status: { portal: true, email: false } });
  });

  it("muda nome e telefone; e-mail, cargo e empresa são recusados", async () => {
    await request(http).patch("/v1/account").set(C).send({ name: "Ana S. Lima", phone: "+55 (11) 98888-7777" }).expect(204);
    const staff = (await request(http).get(`/v1/contacts/${contact}`).set(A).expect(200)).body;
    expect(staff).toMatchObject({ name: "Ana S. Lima", phone: "+55 (11) 98888-7777", jobTitle: "Compradora", email: anaEmail });
    for (const body of [{ email: "outro@acme.com" }, { jobTitle: "Diretora" }, { role: "admin" }, { phone: "abc" }])
      await request(http).patch("/v1/account").set(C).send(body).expect(400);
    // equipe sem ficha de contato não tem telefone
    expect((await request(http).patch("/v1/account").set(A).send({ phone: "11999999999" }).expect(409)).body.code).toBe("no_contact");
  });

  it("tema e avisos ficam gravados na pessoa", async () => {
    await request(http).patch("/v1/account/preferences").set(C).send({ theme: "light", notifications: { status: { portal: false } } }).expect(200);
    expect((await request(http).get("/v1/auth/me").set(C).expect(200)).body.identity.theme).toBe("light");
    expect((await request(http).get("/v1/account").set(C).expect(200)).body.notifications.status).toEqual({ portal: false, email: false });
    await request(http).patch("/v1/account/preferences").set(C).send({ theme: "rosa" }).expect(400);
    await request(http).patch("/v1/account/preferences").set(C).send({ notifications: { status: { portal: true } } }).expect(200);
  });

  it("tema do avatar: a pessoa escolhe o seu, só o admin define o padrão da organização", async () => {
    const me = async (who: Record<string, string>) => (await request(http).get("/v1/auth/me").set(who).expect(200)).body;
    expect((await me(C)).identity.assistantAvatar).toBeNull();
    await request(http).patch("/v1/tenant").set(C).send({ assistantAvatar: "aurora" }).expect(403);
    await request(http).patch("/v1/tenant").set(A).send({ assistantAvatar: "aurora" }).expect(200);
    expect((await me(C)).tenant.assistantAvatar).toBe("aurora");
    await request(http).patch("/v1/account/preferences").set(C).send({ assistantAvatar: "humanoid" }).expect(200);
    expect((await me(C)).identity.assistantAvatar).toBe("humanoid");
    expect((await me(A)).identity.assistantAvatar).toBeNull();
    // outra preferência não mexe no avatar; null volta a seguir a organização
    await request(http).patch("/v1/account/preferences").set(C).send({ theme: "dark" }).expect(200);
    expect((await me(C)).identity.assistantAvatar).toBe("humanoid");
    await request(http).patch("/v1/account/preferences").set(C).send({ assistantAvatar: null }).expect(200);
    expect((await me(C)).identity.assistantAvatar).toBeNull();
    for (const bad of ["robo", ""]) await request(http).patch("/v1/account/preferences").set(C).send({ assistantAvatar: bad }).expect(400);
  });

  it("foto: valida pelo conteúdo, troca, remove e é só da própria pessoa", async () => {
    expect((await put(C, Buffer.from("<svg/>")).expect(400)).body.code).toBe("invalid_image");
    expect((await put(C, png(300, 200)).expect(400)).body.code).toBe("invalid_dimensions");
    expect((await put(C, png(4000, 4000)).expect(400)).body.code).toBe("invalid_dimensions");
    expect((await put(C, Buffer.concat([png(128, 128), Buffer.alloc(1024 * 1024)])).expect(400)).body.code).toBe("file_too_large");
    const first = (await put(C, png(128, 128)).expect(200)).body.avatarVersion;
    expect((await request(http).get("/v1/auth/me").set(C).expect(200)).body.identity.avatarVersion).toBe(first);
    const img = await request(http).get("/v1/account/avatar").set(C).expect(200);
    expect(img.headers["content-type"]).toBe("image/png");
    expect(img.headers["content-security-policy"]).toContain("sandbox");
    await request(http).get("/v1/account/avatar").set(A).expect(404); // cada um só enxerga a sua
    await put(C, png(256, 256)).expect(200);
    const me = (await request(http).get("/v1/auth/me").set(C).expect(200)).body.identity.id;
    expect(await readdir(join(store, "avatars", me))).toHaveLength(1); // a anterior foi apagada
    await request(http).delete("/v1/account/avatar").set(C).expect(204);
    await request(http).get("/v1/account/avatar").set(C).expect(404);
    expect(await readdir(join(store, "avatars", me))).toHaveLength(0);
  });

  it("sessões: lista as próprias, encerra outra e não a atual", async () => {
    const other = bearer((await request(http).post("/v1/auth/login").send({ email: anaEmail, password: PASS }).expect(200)).body.token);
    await request(http).get("/v1/account").set(other).set("User-Agent", "Mozilla/5.0 Firefox/130.0").expect(200);
    const list = (await request(http).get("/v1/account/sessions").set(C).expect(200)).body as { id: string; current: boolean; userAgent: string | null }[];
    expect(list.filter((s) => s.current)).toHaveLength(1);
    const target = list.find((s) => s.userAgent?.includes("Firefox"))!;
    await request(http).delete(`/v1/account/sessions/${list.find((s) => s.current)!.id}`).set(C).expect(409);
    await request(http).delete(`/v1/account/sessions/${target.id}`).set(A).expect(404); // de outra pessoa
    await request(http).delete(`/v1/account/sessions/${target.id}`).set(C).expect(200);
    await request(http).get("/v1/account").set(other).expect(401);
    await request(http).post("/v1/account/sessions/revoke-others").set(C).expect(200);
    await request(http).get("/v1/account").set(C).expect(200);
  });

  it("avisa o solicitante do que a equipe faz, nunca de nota interna nem do que ele mesmo fez", async () => {
    await request(http).post("/v1/notifications/read").set(C).send({}).expect(204);
    const before = (await notices()).items.length;
    const id = await ticket("Aviso de teste");
    await request(http).post(`/v1/tickets/${id}/assume`).set(A).expect(200); // novo -> em atendimento
    await request(http).post(`/v1/tickets/${id}/messages`).set(A).send({ body: "segredo interno", visibility: "internal" }).expect(201);
    await request(http).post(`/v1/tickets/${id}/messages`).set(A).send({ body: "Pode testar agora?" }).expect(201);
    await request(http).post(`/v1/portal/tickets/${id}/messages`).set(C).send({ body: "Testei" }).expect(201);
    const after = await notices();
    const mine = after.items.slice(0, after.items.length - before);
    expect(mine.map((n) => n.kind).sort()).toEqual(["ticket.opened", "ticket.reply", "ticket.status"]);
    expect(mine.every((n) => n.link === `/portal/tickets/${id}`)).toBe(true);
    expect(JSON.stringify(after)).not.toContain("segredo");
    expect(after.unread).toBe(3);
  });

  it("respeita o que a pessoa desligou", async () => {
    await request(http).patch("/v1/account/preferences").set(C).send({ notifications: { opened: { portal: false }, reply: { portal: false }, status: { portal: false } } }).expect(200);
    const before = (await notices()).items.length;
    const id = await ticket("Sem avisos");
    await request(http).post(`/v1/tickets/${id}/assume`).set(A).expect(200);
    await request(http).post(`/v1/tickets/${id}/messages`).set(A).send({ body: "Olá" }).expect(201);
    expect((await notices()).items.length).toBe(before);
  });

  it("e-mail: só entra na fila com SMTP ligado e a opção marcada, e sai com o texto do solicitante", async () => {
    process.env.SMTP_HOST = "smtp.invalid";
    process.env.MAIL_FROM = "axion@test.axion";
    expect((await request(http).get("/v1/account").set(C).expect(200)).body.emailAvailable).toBe(true);
    await request(http).patch("/v1/account/preferences").set(C).send({ notifications: { reply: { email: true } } }).expect(200);
    const id = await ticket("Com e-mail");
    await request(http).post(`/v1/tickets/${id}/assume`).set(A).expect(200);
    await request(http).post(`/v1/tickets/${id}/messages`).set(A).send({ body: "Resolvido aqui" }).expect(201);

    const { MailWorker } = await import("../dist/mail/mail.worker.js");
    const worker = app.get(MailWorker, { strict: false }) as unknown as { runOnce(): Promise<number>; transport?: unknown };
    const sent: { to: { address: string }; subject: string; text: string }[] = [];
    worker.transport = { sendMail: async (m: never) => { sent.push(m); }, close() {} };
    process.env.MAIL_GROUP_SECONDS = "0";
    await worker.runOnce();
    const mine = sent.filter((m) => m.to.address === anaEmail);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.subject).toMatch(/^Nova resposta no chamado #\d+$/);
    expect(mine[0]!.text).toContain("/pt-BR/portal/tickets/" + id);
  });
});
