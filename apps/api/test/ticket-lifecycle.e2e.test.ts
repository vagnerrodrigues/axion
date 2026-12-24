import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";

/**
 * Atendimento de ponta a ponta: o cliente abre com anexo, a equipe assume, responde e aponta horas, o chamado é fechado,
 * o complemento é recusado e a reabertura devolve a conversa. As regras estão em docs/adr/030-fechamento-e-reabertura.md.
 */
let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
const owner = postgres(process.env.DATABASE_URL!, { max: 1 });
const PASS = "senha-muito-segura-123";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
type Auth = { Authorization: string };
const bearer = (t: string): Auth => ({ Authorization: `Bearer ${t}` });

beforeAll(async () => {
  process.env.ATTACHMENTS_DIR = await mkdtemp(join(tmpdir(), "axion-life-"));
  const { createApp } = await import("../dist/app.factory.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
});
afterAll(async () => { await app?.close(); await owner.end(); });

async function signup(tenantName: string, name = "Admin") {
  const r = await request(http).post("/v1/auth/signup").send({ tenantName, name, email: `life-${randomUUID()}@test.axion`, password: PASS }).expect(201);
  return { tenantId: r.body.tenantId as string, auth: bearer(r.body.token) };
}
/** Pessoa do cliente com acesso ao portal. */
async function portalUser(admin: Auth, clientId: string, name: string) {
  const c = (await request(http).post(`/v1/clients/${clientId}/contacts`).set(admin).send({ name, email: `${randomUUID()}@cliente.com` }).expect(201)).body.id as string;
  const inv = await request(http).post(`/v1/contacts/${c}/portal-invite`).set(admin).expect(201);
  const acc = await request(http).post(`/v1/auth/invitations/${inv.body.token}/accept`).send({ name, password: PASS }).expect(201);
  return bearer(acc.body.token);
}
const send = (who: Auth, base: string, name: string, type: string, data: Buffer) =>
  request(http).post(`${base}/attachments?name=${encodeURIComponent(name)}`).set(who).set("Content-Type", "application/octet-stream").set("x-file-type", type).send(data);
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const DAY = 86_400_000;

describe("Atendimento de ponta a ponta", () => {
  let A: Awaited<ReturnType<typeof signup>>;
  let tech: Auth, ana: Auth, bia: Auth, outra: Auth, B: Auth;
  let techId = "", clientId = "", contractId = "", id = "", portal = "", staff = "";
  const files: Record<string, string> = {};
  const get = async (who: Auth, url: string) => (await request(http).get(url).set(who).expect(200)).body;
  const status = async (s: string, ticket = id) => {
    await request(http).post(`/v1/tickets/${ticket}/assume`).set(tech); // sem responsável a equipe não mexe (ADR-032)
    const cur = await get(A.auth, `/v1/tickets/${ticket}`);
    return (await request(http).patch(`/v1/tickets/${ticket}`).set(tech).send({ version: cur.version, status: s }).expect(200)).body;
  };

  beforeAll(async () => {
    A = await signup("Consultoria Ponta a Ponta", "Gestora");
    const s = await signup("Temp", "Téc Caio");
    [{ identity_id: techId }] = await owner`INSERT INTO memberships (tenant_id, identity_id, role)
      SELECT ${A.tenantId}, identity_id, 'technician' FROM memberships WHERE tenant_id = ${s.tenantId} RETURNING identity_id` as unknown as [{ identity_id: string }];
    await request(http).post("/v1/auth/select-tenant").set(s.auth).send({ tenantId: A.tenantId }).expect(200);
    tech = s.auth;
    clientId = (await request(http).post("/v1/clients").set(A.auth).send({ name: "Metalúrgica Sul" }).expect(201)).body.id;
    const other = (await request(http).post("/v1/clients").set(A.auth).send({ name: "Concorrente" }).expect(201)).body.id;
    contractId = (await request(http).post("/v1/contracts").set(A.auth).send({
      clientOrgId: clientId, code: `AMS-${Date.now()}`, name: "AMS SAP B1", type: "hours_bank", startsOn: "2026-01-01", hoursIncluded: 20, hourlyRate: 200,
    }).expect(201)).body.id;
    ana = await portalUser(A.auth, clientId, "Ana Cliente");
    bia = await portalUser(A.auth, clientId, "Bia Colega");
    outra = await portalUser(A.auth, other, "Olga Concorrente");
    B = (await signup("Outro Prestador")).auth;
  });

  it("1. cliente abre pelo portal com arquivo e imagem colada", async () => {
    id = (await request(http).post("/v1/portal/tickets").set(ana).send({ subject: "NF-e rejeitada", description: "Rejeição 539", priority: "high" }).expect(201)).body.id;
    portal = `/v1/portal/tickets/${id}`; staff = `/v1/tickets/${id}`;
    files.xml = (await send(ana, portal, "nota.xml", "text/xml", Buffer.from("<nfe/>")).expect(201)).body.id;
    files.print = (await send(ana, portal, "image.png", "image/png", PNG).expect(201)).body.id;
    await request(http).post(`${portal}/messages`).set(ana).send({ attachmentIds: [files.xml, files.print] }).expect(201);
    const t = await get(tech, staff);
    expect(t).toMatchObject({ status: "new", channel: "portal", priority: "high", clientOrgId: clientId, firstRespondedAt: null });
    expect(t.messages[0]).toMatchObject({ authorType: "contact" });
    expect(t.messages[0].attachments.map((a: { contentType: string }) => a.contentType)).toEqual(["text/xml", "image/png"]);
    expect(t.resolutionDueAt).toEqual(expect.any(String));
  });

  it("chamado do portal entra no contrato ativo do cliente, para as horas consumirem o saldo", async () => {
    expect((await get(tech, staff)).contractId).toBe(contractId);
  });

  it("2. equipe assume, responde com anexo e aponta horas na mesma mensagem", async () => {
    const cur = await get(tech, staff);
    const mine = await request(http).patch(staff).set(tech).send({ version: cur.version, assigneeId: techId }).expect(200);
    expect(mine.body).toMatchObject({ status: "open", assigneeId: techId });
    files.guia = (await send(tech, staff, "guia.pdf", "application/pdf", Buffer.from("%PDF-1.4")).expect(201)).body.id;
    const r = await request(http).post(`${staff}/messages`).set(tech)
      .send({ body: "Siga o guia em anexo.", attachmentIds: [files.guia], timeEntry: { minutes: 45, billable: true } }).expect(201);
    expect(r.body.timeEntry).toMatchObject({ minutes: 45, messageId: r.body.id, contractId });
    const t = await get(tech, staff);
    expect(t.firstRespondedAt).toEqual(expect.any(String));
    expect(t.timeEntries).toMatchObject([{ minutes: 45, authorName: "Téc Caio", locked: false }]);
    // a mudança automática de status também fica no histórico
    const h = await get(tech, `${staff}/history`);
    expect(h.map((e: { metadata: { changes?: { status?: unknown } } }) => e.metadata?.changes?.status).filter(Boolean)).toEqual([{ from: "new", to: "open" }]);
    // o cliente vê a resposta e o anexo, nunca as horas
    const c = await get(ana, portal);
    expect(c.messages.at(-1)).toMatchObject({ body: "Siga o guia em anexo.", author: "Téc Caio" });
    expect(c.messages.at(-1).attachments.map((a: { id: string }) => a.id)).toEqual([files.guia]);
    expect(JSON.stringify(c)).not.toContain("minutes");
  });

  it("3. aguardando cliente para o relógio; a resposta do cliente com anexo retoma e empurra o prazo", async () => {
    const paused = await status("pending_customer");
    expect(paused.slaPausedAt).toEqual(expect.any(String));
    await owner`UPDATE tickets SET sla_paused_at = sla_paused_at - interval '7 days' WHERE id = ${id}`;
    files.retorno = (await send(ana, portal, "retorno.png", "image/png", PNG).expect(201)).body.id;
    await request(http).post(`${portal}/messages`).set(ana).send({ body: "Segue a tela", attachmentIds: [files.retorno] }).expect(201);
    const t = await get(tech, staff);
    expect(t).toMatchObject({ status: "open", slaPausedAt: null });
    expect(Date.parse(t.resolutionDueAt)).toBeGreaterThan(Date.parse(paused.resolutionDueAt));
    expect(t.slaPausedMinutes).toBeGreaterThan(0);
    expect((await get(tech, `${staff}/history`))[0].metadata.changes.status).toEqual({ from: "pending_customer", to: "open" });
  });

  it("4. nota interna e o anexo dela não existem para o cliente", async () => {
    files.margem = (await send(tech, staff, "margem.png", "image/png", PNG).expect(201)).body.id;
    await request(http).post(`${staff}/messages`).set(tech).send({ body: "cliente em atraso", visibility: "internal", attachmentIds: [files.margem] }).expect(201);
    expect(JSON.stringify(await get(ana, portal))).not.toMatch(new RegExp(`atraso|${files.margem}`));
    await request(http).get(`${portal}/attachments/${files.margem}`).set(ana).expect(404);
    await request(http).get(`${portal}/attachments/${files.margem}/preview`).set(ana).expect(404);
  });

  it("5. colega, outro cliente e outra organização não alcançam o chamado nem os anexos", async () => {
    for (const who of [bia, outra]) {
      await request(http).get(portal).set(who).expect(404);
      await request(http).post(`${portal}/messages`).set(who).send({ body: "oi" }).expect(404);
      await request(http).post(`${portal}/reopen`).set(who).send({ reason: "quero ver" }).expect(404);
      await send(who, portal, "x.png", "image/png", PNG).expect(404);
      for (const f of Object.values(files)) await request(http).get(`${portal}/attachments/${f}`).set(who).expect(404);
    }
    await request(http).get(staff).set(B).expect(404);
    await request(http).post(`${staff}/messages`).set(B).send({ body: "oi" }).expect(404);
    await request(http).post(`${staff}/time-entries`).set(B).send({ minutes: 10 }).expect(404);
    for (const f of Object.values(files)) await request(http).get(`${staff}/attachments/${f}`).set(B).expect(404);
    await request(http).get(portal).expect(401);
  });

  it("6. período de contrato fechado recusa apontamento novo, edição e exclusão (409 period_closed)", async () => {
    const old = (await request(http).post(`${staff}/time-entries`).set(tech).send({ minutes: 30, workDate: "2026-01-10", description: "Janeiro" }).expect(201)).body.id;
    await request(http).post(`/v1/business/contracts/${contractId}/close`).set(A.auth).send({ periodStart: "2026-01-01" }).expect(200);
    const n = (await get(tech, staff)).messages.length;
    for (const r of [
      await request(http).post(`${staff}/time-entries`).set(tech).send({ minutes: 30, workDate: "2026-01-11" }),
      await request(http).post(`${staff}/messages`).set(tech).send({ body: "x", timeEntry: { minutes: 30, workDate: "2026-01-11" } }),
      await request(http).patch(`${staff}/time-entries/${old}`).set(tech).send({ minutes: 60 }),
      await request(http).delete(`${staff}/time-entries/${old}`).set(tech),
    ]) expect([r.status, r.body.code]).toEqual([409, "period_closed"]);
    expect((await get(tech, staff)).messages).toHaveLength(n);
  });

  it("7. resolvido: a mensagem do cliente devolve o chamado para a equipe, e o tempo parado não conta no prazo", async () => {
    const before = await status("resolved");
    expect(before.resolvedAt).toEqual(expect.any(String));
    await owner`UPDATE tickets SET resolved_at = resolved_at - interval '7 days' WHERE id = ${id}`;
    await request(http).post(`${portal}/messages`).set(ana).send({ body: "Voltou a dar erro" }).expect(201);
    const t = await get(tech, staff);
    expect(t).toMatchObject({ status: "open", resolvedAt: null });
    expect(Date.parse(t.resolutionDueAt)).toBeGreaterThan(Date.parse(before.resolutionDueAt));
  });

  it("8. fechado: cliente não envia complemento nem anexo; continua lendo e baixando", async () => {
    await status("resolved");
    const closed = await status("closed");
    expect(closed.closedAt).toEqual(expect.any(String));
    const pre = (await get(ana, portal)).messages.length;
    const m = await request(http).post(`${portal}/messages`).set(ana).send({ body: "mais uma coisa" });
    expect([m.status, m.body.code]).toEqual([409, "ticket_closed"]);
    const f = await send(ana, portal, "a.png", "image/png", PNG);
    expect([f.status, f.body.code]).toEqual([409, "ticket_closed"]);
    const c = await get(ana, portal);
    expect(c).toMatchObject({ status: "closed", reopenUntil: expect.any(String) });
    expect(c.messages).toHaveLength(pre);
    await request(http).get(`${portal}/attachments/${files.guia}`).set(ana).expect(200);
  });

  it("8b. fechado: equipe também não responde ao cliente, mas ainda anota e aponta horas", async () => {
    const r = await request(http).post(`${staff}/messages`).set(tech).send({ body: "Só confirmando" });
    expect([r.status, r.body.code]).toEqual([409, "ticket_closed"]);
    await request(http).post(`${staff}/messages`).set(tech).send({ body: "Horas do relatório", visibility: "internal", timeEntry: { minutes: 15 } }).expect(201);
    expect((await get(tech, staff)).status).toBe("closed");
  });

  it("9. cliente reabre dentro do prazo, com motivo, e volta a enviar complemento", async () => {
    await request(http).post(`${portal}/reopen`).set(ana).send({ reason: "  " }).expect(400);
    await request(http).post(`${portal}/reopen`).set(ana).send({ reason: "O erro voltou na nota 1234" }).expect(201);
    const t = await get(tech, staff);
    expect(t).toMatchObject({ status: "open", resolvedAt: null, closedAt: null, assigneeId: techId });
    expect(t.messages.at(-1)).toMatchObject({ body: "O erro voltou na nota 1234", authorType: "contact", visibility: "public" });
    expect((await get(tech, `${staff}/history`))[0]).toMatchObject({ action: "ticket.reopened", metadata: { via: "portal", changes: { status: { from: "closed", to: "open" } } } });
    await request(http).post(`${portal}/messages`).set(ana).send({ body: "Agora com detalhes" }).expect(201);
    const again = await request(http).post(`${portal}/reopen`).set(ana).send({ reason: "de novo" });
    expect([again.status, again.body.code]).toEqual([409, "not_closed"]);
  });

  it("10. passado o prazo o cliente não reabre; a equipe sim", async () => {
    await status("closed");
    await owner`UPDATE tickets SET closed_at = ${ago(8 * DAY)}, resolved_at = ${ago(8 * DAY)} WHERE id = ${id}`;
    expect((await get(ana, portal)).reopenUntil).toBeNull();
    const r = await request(http).post(`${portal}/reopen`).set(ana).send({ reason: "tarde demais" });
    expect([r.status, r.body.code]).toEqual([409, "reopen_expired"]);
    expect(await status("open")).toMatchObject({ status: "open", resolvedAt: null, closedAt: null });
    await request(http).post(`${portal}/messages`).set(ana).send({ body: "Obrigada" }).expect(201);
  });

  it("11. cancelado não aceita complemento nem reabertura pelo cliente", async () => {
    await status("cancelled");
    expect((await get(ana, portal)).reopenUntil).toBeNull();
    expect((await request(http).post(`${portal}/messages`).set(ana).send({ body: "x" }).expect(409)).body.code).toBe("ticket_closed");
    expect((await request(http).post(`${portal}/reopen`).set(ana).send({ reason: "quero de volta" }).expect(409)).body.code).toBe("ticket_cancelled");
  });

  it("12. voltar de fechado para resolvido tira a data de fechamento", async () => {
    const t = (await request(http).post("/v1/portal/tickets").set(ana).send({ subject: "Outro assunto" }).expect(201)).body.id;
    await status("closed", t);
    expect(await status("resolved", t)).toMatchObject({ status: "resolved", closedAt: null, resolvedAt: expect.any(String) });
  });

  it("13. mudar status e prioridade juntos não perde o tempo de pausa", async () => {
    const t = (await request(http).post("/v1/portal/tickets").set(ana).send({ subject: "Pausa e prioridade", priority: "low" }).expect(201)).body.id;
    await status("pending_vendor", t);
    await owner`UPDATE tickets SET sla_paused_at = sla_paused_at - interval '7 days' WHERE id = ${t}`;
    const cur = await get(tech, `/v1/tickets/${t}`);
    const both = (await request(http).patch(`/v1/tickets/${t}`).set(tech).send({ version: cur.version, status: "open", priority: "medium" }).expect(200)).body;
    const ref = (await request(http).post("/v1/portal/tickets").set(ana).send({ subject: "Referência", priority: "medium" }).expect(201)).body.id;
    expect(Date.parse(both.resolutionDueAt) - Date.parse((await get(tech, `/v1/tickets/${ref}`)).resolutionDueAt)).toBeGreaterThan(DAY);
  });

  it("dois contratos ativos: a equipe escolhe, o portal não adivinha", async () => {
    await request(http).post("/v1/contracts").set(A.auth).send({
      clientOrgId: clientId, code: `PRJ-${Date.now()}`, name: "Projeto", type: "time_and_materials", startsOn: "2026-01-01", hourlyRate: 250,
    }).expect(201);
    const t = (await request(http).post("/v1/portal/tickets").set(ana).send({ subject: "Sem adivinhar" }).expect(201)).body.id;
    expect((await get(tech, `/v1/tickets/${t}`)).contractId).toBeNull();
  });
});
