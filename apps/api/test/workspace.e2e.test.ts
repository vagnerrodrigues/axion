import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";

/** Estação de trabalho do chamado: autores, anexos e edição/exclusão de apontamentos. */
let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
const owner = postgres(process.env.DATABASE_URL!, { max: 1 });
const password = "senha-muito-segura-123";

async function signup(tenantName: string, name = "Admin") {
  const email = `ws-${randomUUID()}@test.axion`;
  const r = await request(http).post("/v1/auth/signup").send({ tenantName, name, email, password }).expect(201);
  return { tenantId: r.body.tenantId as string, token: r.body.token as string, auth: { Authorization: `Bearer ${r.body.token}` } };
}

beforeAll(async () => {
  process.env.ATTACHMENTS_DIR = await mkdtemp(join(tmpdir(), "axion-att-"));
  const { createApp } = await import("../dist/app.factory.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
});
afterAll(async () => { await app?.close(); await owner.end(); });

describe("Estação de trabalho do chamado", () => {
  let A: Awaited<ReturnType<typeof signup>>;
  let tech: { Authorization: string };
  let ticketId = "";
  let contractId = "";

  beforeAll(async () => {
    A = await signup("Consultoria WS", "Vagner Admin");
    const s = await signup("Temp", "Téc Ana");
    await owner`INSERT INTO memberships (tenant_id, identity_id, role)
                SELECT ${A.tenantId}, identity_id, 'technician' FROM memberships WHERE tenant_id = ${s.tenantId}`;
    await request(http).post("/v1/auth/select-tenant").set(s.auth).send({ tenantId: A.tenantId }).expect(200);
    tech = s.auth;
    const c = await request(http).post("/v1/clients").set(A.auth).send({ name: "Empresa WS", taxId: `${Date.now()}` }).expect(201);
    const k = await request(http).post("/v1/contracts").set(A.auth).send({
      clientOrgId: c.body.id, code: `WS-${Date.now()}`, name: "AMS", type: "hours_bank", startsOn: "2026-01-01", hoursIncluded: 10, hourlyRate: 200,
    }).expect(201);
    contractId = k.body.id;
    const t = await request(http).post("/v1/tickets").set(A.auth).send({ subject: "Erro fiscal", contractId }).expect(201);
    ticketId = t.body.id;
    await request(http).post(`/v1/tickets/${ticketId}/assume`).set(A.auth).expect(200);
  });

  it("mensagens e apontamentos trazem o nome do autor e o contrato", async () => {
    await request(http).post(`/v1/tickets/${ticketId}/messages`).set(A.auth).send({ body: "Analisando", visibility: "internal" }).expect(201);
    await request(http).post(`/v1/tickets/${ticketId}/time-entries`).set(tech).send({ minutes: 90, description: "Logs", billable: true }).expect(201);
    const r = await request(http).get(`/v1/tickets/${ticketId}`).set(A.auth).expect(200);
    expect(r.body.messages[0].authorName).toBe("Vagner Admin");
    expect(r.body.messages[0].attachments).toEqual([]);
    expect(r.body.timeEntries[0]).toMatchObject({ authorName: "Téc Ana", minutes: 90, locked: false });
    expect(r.body.contract.id).toBe(contractId);
  });

  it("anexo enviado antes vira parte da resposta e baixa como arquivo", async () => {
    const up = await request(http).post(`/v1/tickets/${ticketId}/attachments?name=${encodeURIComponent("log fiscal.txt")}`)
      .set(A.auth).set("Content-Type", "application/octet-stream").set("x-file-type", "text/plain").send(Buffer.from("conteúdo do log")).expect(201);
    expect(up.body).toMatchObject({ fileName: "log fiscal.txt", sizeBytes: Buffer.byteLength("conteúdo do log") });
    // outra pessoa não pode prender o anexo de alguém na própria mensagem
    await request(http).post(`/v1/tickets/${ticketId}/messages`).set(tech).send({ body: "x", attachmentIds: [up.body.id] }).expect(400);
    await request(http).post(`/v1/tickets/${ticketId}/messages`).set(A.auth).send({ body: "Segue o log", attachmentIds: [up.body.id] }).expect(201);
    const r = await request(http).get(`/v1/tickets/${ticketId}`).set(A.auth).expect(200);
    const msg = r.body.messages.find((m: { body: string }) => m.body === "Segue o log");
    expect(msg.attachments.map((a: { id: string }) => a.id)).toEqual([up.body.id]);
    const d = await request(http).get(`/v1/tickets/${ticketId}/attachments/${up.body.id}`).set(A.auth).buffer(true)
      .parse((res, cb) => { const chunks: Buffer[] = []; res.on("data", (c: Buffer) => chunks.push(c)); res.on("end", () => cb(null, Buffer.concat(chunks))); })
      .expect(200);
    expect(d.headers["content-disposition"]).toContain("attachment");
    expect((d.body as Buffer).toString()).toBe("conteúdo do log");
    const B = await signup("Outro WS");
    await request(http).get(`/v1/tickets/${ticketId}/attachments/${up.body.id}`).set(B.auth).expect(404);
  });

  it("recusa anexo vazio ou sem corpo binário", async () => {
    await request(http).post(`/v1/tickets/${ticketId}/attachments?name=a.txt`).set(A.auth).send({ x: 1 }).expect(400);
    await request(http).post(`/v1/tickets/${ticketId}/attachments?name=a.txt`).set(A.auth).set("Content-Type", "application/octet-stream").send(Buffer.alloc(0)).expect(400);
  });

  it("quem apontou edita e exclui; outro técnico não; gestor sim", async () => {
    const mine = await request(http).post(`/v1/tickets/${ticketId}/time-entries`).set(A.auth).send({ minutes: 30, description: "Ajuste", billable: true }).expect(201);
    await request(http).patch(`/v1/tickets/${ticketId}/time-entries/${mine.body.id}`).set(tech).send({ minutes: 60 }).expect(403);
    const e = await request(http).patch(`/v1/tickets/${ticketId}/time-entries/${mine.body.id}`).set(A.auth).send({ minutes: 45, billable: false }).expect(200);
    expect(e.body).toMatchObject({ minutes: 45, billable: false, billRate: mine.body.billRate });
    await request(http).patch(`/v1/tickets/${ticketId}/time-entries/${mine.body.id}`).set(A.auth).send({}).expect(400);
    await request(http).delete(`/v1/tickets/${ticketId}/time-entries/${mine.body.id}`).set(tech).expect(403);
    await request(http).delete(`/v1/tickets/${ticketId}/time-entries/${mine.body.id}`).set(A.auth).expect(204);

    const r = await request(http).get(`/v1/tickets/${ticketId}`).set(A.auth).expect(200);
    const techEntry = r.body.timeEntries.find((x: { authorName: string }) => x.authorName === "Téc Ana");
    await request(http).patch(`/v1/tickets/${ticketId}/time-entries/${techEntry.id}`).set(A.auth).send({ description: "Logs e ajuste" }).expect(200);
    expect(r.body.timeEntries).toHaveLength(1);

    const audit = await owner`SELECT action FROM audit_events WHERE tenant_id = ${A.tenantId} AND action LIKE 'time_entry.%'`;
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(["time_entry.updated", "time_entry.deleted"]));
  });

  it("apontamento em período fechado fica travado", async () => {
    const old = await request(http).post(`/v1/tickets/${ticketId}/time-entries`).set(A.auth)
      .send({ minutes: 60, description: "Janeiro", workDate: "2026-01-15" }).expect(201);
    await request(http).post(`/v1/business/contracts/${contractId}/close`).set(A.auth).send({ periodStart: "2026-01-01" }).expect(200);
    const r = await request(http).get(`/v1/tickets/${ticketId}`).set(A.auth).expect(200);
    expect(r.body.timeEntries.find((x: { id: string }) => x.id === old.body.id).locked).toBe(true);
    await request(http).patch(`/v1/tickets/${ticketId}/time-entries/${old.body.id}`).set(A.auth).send({ minutes: 30 }).expect(409);
    await request(http).delete(`/v1/tickets/${ticketId}/time-entries/${old.body.id}`).set(A.auth).expect(409);
  });

  it("mensagem com horas grava os dois no mesmo envio, ou nenhum", async () => {
    const r = await request(http).post(`/v1/tickets/${ticketId}/messages`).set(tech)
      .send({ body: "Ajustei o parâmetro fiscal e testei com o cliente.", visibility: "public", timeEntry: { minutes: 75, billable: false } }).expect(201);
    expect(r.body.timeEntry).toMatchObject({ minutes: 75, billable: false, description: "Ajustei o parâmetro fiscal e testei com o cliente." });
    const before = await request(http).get(`/v1/tickets/${ticketId}`).set(A.auth).expect(200);
    // período de janeiro já fechado: o apontamento falha e a mensagem também não fica
    await request(http).post(`/v1/tickets/${ticketId}/messages`).set(A.auth)
      .send({ body: "Não deve ficar", timeEntry: { minutes: 30, workDate: "2026-01-20" } }).expect(409);
    const after = await request(http).get(`/v1/tickets/${ticketId}`).set(A.auth).expect(200);
    expect(after.body.messages).toHaveLength(before.body.messages.length);
    expect(after.body.timeEntries).toHaveLength(before.body.timeEntries.length);
    const plain = await request(http).post(`/v1/tickets/${ticketId}/messages`).set(A.auth).send({ body: "Só resposta" }).expect(201);
    expect(plain.body.timeEntry).toBeNull();
  });

  it("apontamento fica ligado à mensagem e entra no histórico", async () => {
    const r = await request(http).post(`/v1/tickets/${ticketId}/messages`).set(tech)
      .send({ body: "Revisei o XML com o cliente.", visibility: "internal", timeEntry: { minutes: 30, billable: true } }).expect(201);
    expect(r.body.timeEntry.messageId).toBe(r.body.id);
    const t = await request(http).get(`/v1/tickets/${ticketId}`).set(A.auth).expect(200);
    const linked = t.body.timeEntries.filter((e: { messageId: string | null }) => e.messageId === r.body.id);
    expect(linked).toHaveLength(1);
    // editar o apontamento não cria outro
    await request(http).patch(`/v1/tickets/${ticketId}/time-entries/${linked[0].id}`).set(tech).send({ minutes: 45 }).expect(200);
    const t2 = await request(http).get(`/v1/tickets/${ticketId}`).set(A.auth).expect(200);
    expect(t2.body.timeEntries.filter((e: { messageId: string | null }) => e.messageId === r.body.id)).toMatchObject([{ minutes: 45 }]);
    expect(t2.body).toHaveProperty("requesterReadAt", null);
    const h = await request(http).get(`/v1/tickets/${ticketId}/history`).set(A.auth).expect(200);
    const actions = h.body.map((e: { action: string }) => e.action);
    expect(actions).toEqual(expect.arrayContaining(["time_entry.created", "time_entry.updated", "ticket.message_added"]));
    expect(h.body[0]).toHaveProperty("actorName");
  });
});
