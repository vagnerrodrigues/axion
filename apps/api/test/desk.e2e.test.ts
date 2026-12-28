import { randomUUID } from "node:crypto";
import postgres from "postgres";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";

let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
const owner = postgres(process.env.DATABASE_URL!, { max: 1 });

const password = "senha-muito-segura-123";
async function signup(tenantName: string) {
  const email = `desk-${randomUUID()}@test.axion`;
  const r = await request(http).post("/v1/auth/signup").send({ tenantName, name: "Admin", email, password }).expect(201);
  return { token: r.body.token as string, tenantId: r.body.tenantId as string, auth: { Authorization: `Bearer ${r.body.token}` } };
}

beforeAll(async () => {
  const { createApp } = await import("../dist/app.factory.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
});
afterAll(async () => { await app?.close(); await owner.end(); });

describe("Desk e Business", () => {
  let A: Awaited<ReturnType<typeof signup>>;
  let clientId = "";
  let contractId = "";
  let ticket: { id: string; number: number; version: number; resolutionDueAt: string; firstResponseDueAt: string };

  beforeAll(async () => {
    A = await signup("Prestador A");
    await request(http).post("/v1/sla-policies").set(A.auth).send({
      name: "Padrão 24x7", isDefault: true,
      targets: [
        { priority: "high", firstResponseMinutes: 30, resolutionMinutes: 240 },
        { priority: "medium", firstResponseMinutes: 60, resolutionMinutes: 480 },
      ],
    }).expect(201);
    const c = await request(http).post("/v1/clients").set(A.auth)
      .send({ name: "Cliente SAP", domain: "cliente-sap.com.br", taxId: `${Date.now()}` }).expect(201);
    clientId = c.body.id;
    const k = await request(http).post("/v1/contracts").set(A.auth).send({
      clientOrgId: clientId, code: `AMS-${Date.now()}`, name: "AMS SAP B1", type: "hours_bank",
      startsOn: "2026-01-01", hoursIncluded: 10, recurringFee: 5000, hourlyRate: 250, overageRate: 300,
    }).expect(201);
    contractId = k.body.id;
  });

  it("abre chamado ligado ao contrato com prazos de SLA calculados", async () => {
    const before = Date.now();
    const r = await request(http).post("/v1/tickets").set(A.auth)
      .send({ subject: "Erro ao gerar NF no SAP B1", priority: "high", contractId }).expect(201);
    ticket = r.body;
    expect(r.body.number).toBeGreaterThan(0);
    expect(r.body.clientOrgId).toBe(clientId);
    const fr = Date.parse(r.body.firstResponseDueAt) - before;
    expect(fr).toBeGreaterThanOrEqual(29 * 60_000);
    expect(fr).toBeLessThanOrEqual(31 * 60_000);
  });

  it("lista e busca por número e por texto", async () => {
    const byNum = await request(http).get(`/v1/tickets?q=%23${ticket.number}`).set(A.auth).expect(200);
    expect(byNum.body.items.map((t: { id: string }) => t.id)).toEqual([ticket.id]);
    const byText = await request(http).get("/v1/tickets?q=NF&status=active").set(A.auth).expect(200);
    expect(byText.body.items.some((t: { id: string }) => t.id === ticket.id)).toBe(true);
  });

  it("primeira resposta pública registra o SLA e abre o chamado", async () => {
    // responsável direto no banco: o chamado continua "novo" e quem o abre é a resposta
    await owner`UPDATE tickets SET assignee_id = (SELECT identity_id FROM memberships WHERE tenant_id = ${A.tenantId} AND role = 'admin') WHERE id = ${ticket.id}`;
    await request(http).post(`/v1/tickets/${ticket.id}/messages`).set(A.auth).send({ body: "Nota interna", visibility: "internal" }).expect(201);
    let t = await request(http).get(`/v1/tickets/${ticket.id}`).set(A.auth).expect(200);
    expect(t.body.firstRespondedAt).toBeNull();
    await request(http).post(`/v1/tickets/${ticket.id}/messages`).set(A.auth).send({ body: "Estamos analisando." }).expect(201);
    t = await request(http).get(`/v1/tickets/${ticket.id}`).set(A.auth).expect(200);
    expect(t.body.firstRespondedAt).not.toBeNull();
    expect(t.body.status).toBe("open");
    expect(t.body.messages).toHaveLength(2);
    ticket.version = t.body.version;
  });

  it("pausa o SLA aguardando cliente e empurra o prazo ao retomar", async () => {
    let r = await request(http).patch(`/v1/tickets/${ticket.id}`).set(A.auth).send({ version: ticket.version, status: "pending_customer" }).expect(200);
    expect(r.body.slaPausedAt).not.toBeNull();
    // Simula 2 horas de pausa.
    await owner`UPDATE tickets SET sla_paused_at = sla_paused_at - interval '2 hours' WHERE id = ${ticket.id}`;
    const dueBefore = Date.parse(r.body.resolutionDueAt);
    const cur = await request(http).get(`/v1/tickets/${ticket.id}`).set(A.auth).expect(200);
    r = await request(http).patch(`/v1/tickets/${ticket.id}`).set(A.auth).send({ version: cur.body.version, status: "open" }).expect(200);
    expect(r.body.slaPausedAt).toBeNull();
    expect(r.body.slaPausedMinutes).toBe(120);
    expect(Date.parse(r.body.resolutionDueAt) - dueBefore).toBe(120 * 60_000);
    ticket.version = r.body.version;
  });

  it("recusa atualização com versão antiga (trava otimista)", async () => {
    const r = await request(http).patch(`/v1/tickets/${ticket.id}`).set(A.auth).send({ version: 1, priority: "low" }).expect(409);
    expect(r.body.code).toBe("version_conflict");
  });

  it("horas apontadas consomem o contrato e geram alerta e margem", async () => {
    await request(http).post(`/v1/tickets/${ticket.id}/time-entries`).set(A.auth).send({ minutes: 9 * 60, description: "Análise e correção" }).expect(201);
    const u = await request(http).get(`/v1/contracts/${contractId}/usage`).set(A.auth).expect(200);
    expect(u.body.billableHours).toBe(9);
    expect(u.body.alert).toBe("warning");
    expect(u.body.revenue).toBe("5000.00");
    await request(http).post(`/v1/tickets/${ticket.id}/time-entries`).set(A.auth).send({ minutes: 120 }).expect(201);
    const u2 = await request(http).get(`/v1/contracts/${contractId}/usage`).set(A.auth).expect(200);
    expect(u2.body.alert).toBe("exceeded");
    expect(u2.body.revenue).toBe("5300.00"); // 1h excedente a 300
  });

  it("técnico não vê valores financeiros nem cria contrato", async () => {
    const techEmail = `tech-${randomUUID()}@test.axion`;
    const s = await request(http).post("/v1/auth/signup").send({ tenantName: "Temp", name: "Téc", email: techEmail, password }).expect(201);
    await owner`INSERT INTO memberships (tenant_id, identity_id, role)
                SELECT ${A.tenantId}, identity_id, 'technician' FROM memberships WHERE tenant_id = ${s.body.tenantId}`;
    await request(http).post("/v1/auth/select-tenant").set({ Authorization: `Bearer ${s.body.token}` }).send({ tenantId: A.tenantId }).expect(200);
    const tech = { Authorization: `Bearer ${s.body.token}` };
    const list = await request(http).get(`/v1/contracts?clientId=${clientId}`).set(tech).expect(200);
    expect(list.body[0]).not.toHaveProperty("hourlyRate");
    const u = await request(http).get(`/v1/contracts/${contractId}/usage`).set(tech).expect(200);
    expect(u.body).not.toHaveProperty("margin");
    await request(http).post("/v1/contracts").set(tech).send({}).expect(403);
  });

  it("outro tenant não enxerga nem altera nada do tenant A", async () => {
    const B = await signup("Prestador B");
    await request(http).get(`/v1/tickets/${ticket.id}`).set(B.auth).expect(404);
    await request(http).get(`/v1/clients/${clientId}`).set(B.auth).expect(404);
    const list = await request(http).get("/v1/tickets").set(B.auth).expect(200);
    expect(list.body.items).toEqual([]);
    await request(http).post("/v1/tickets").set(B.auth).send({ subject: "x", contractId }).expect(400);
    await request(http).post(`/v1/tickets/${ticket.id}/messages`).set(B.auth).send({ body: "invasão" }).expect(404);
  });

  it("toda mudança fica na auditoria", async () => {
    const rows = await owner<{ action: string }[]>`SELECT action FROM audit_events WHERE tenant_id = ${A.tenantId}`;
    const actions = new Set(rows.map((r) => r.action));
    for (const a of ["client.created", "contract.created", "ticket.created", "ticket.updated", "ticket.message_added", "time_entry.created", "sla_policy.created"]) {
      expect(actions.has(a)).toBe(true);
    }
  });
});

describe("SLA padrão", () => {
  it("organização nova já nasce com SLA de horário comercial e o chamado ganha prazo", async () => {
    const B = await signup("Prestador SLA");
    const list = await request(http).get("/v1/sla-policies").set(B.auth).expect(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0]).toMatchObject({ isDefault: true, name: "Padrão (horário comercial)" });
    expect(list.body[0].calendarId).toBeTruthy();
    expect(list.body[0].targets).toHaveLength(4);

    const t = await request(http).post("/v1/tickets").set(B.auth).send({ subject: "Sem contrato", priority: "high" }).expect(201);
    expect(t.body.resolutionDueAt).toBeTruthy();
    expect(t.body.firstResponseDueAt).toBeTruthy();

    await request(http).post("/v1/sla-policies/standard").set(B.auth).send({ locale: "en" }).expect(409);
  });

  it("padrão pode ser recriado quando a organização não tem nenhum", async () => {
    const C = await signup("Prestador Sem SLA");
    await owner`DELETE FROM sla_policies WHERE tenant_id = ${C.tenantId}`;
    const r = await request(http).post("/v1/sla-policies/standard").set(C.auth).send({ locale: "es" }).expect(201);
    expect(r.body).toMatchObject({ isDefault: true, name: "Estándar (horario laboral)" });
  });
});

describe("SLA por cliente", () => {
  const targets = (fr: number) => (["critical", "high", "medium", "low"] as const).map((priority) => ({ priority, firstResponseMinutes: fr, resolutionMinutes: fr * 4 }));

  it("usa contrato, depois cliente, depois padrão; só gestor define; editar política vale para chamados novos", async () => {
    const A = await signup("Prestador SLA");
    const B = await signup("Outro prestador");
    const policy = async (who: typeof A, name: string, fr: number) =>
      (await request(http).post("/v1/sla-policies").set(who.auth).send({ name, targets: targets(fr) }).expect(201)).body.id as string;
    const std = (await request(http).get("/v1/sla-policies").set(A.auth).expect(200)).body.find((p: { isDefault: boolean }) => p.isDefault);
    await request(http).patch(`/v1/sla-policies/${std.id}`).set(A.auth).send({ targets: targets(100), calendar: null }).expect(200);
    const vip = await policy(A, "VIP", 10);
    const ams = await policy(A, "AMS", 20);
    const alien = await policy(B, "Alheia", 5);

    const clientId = (await request(http).post("/v1/clients").set(A.auth).send({ name: "Cliente VIP" }).expect(201)).body.id as string;
    const due = async (extra: Record<string, unknown>) => {
      const before = Date.now();
      const t = (await request(http).post("/v1/tickets").set(A.auth).send({ subject: "prazo", priority: "medium", ...extra }).expect(201)).body;
      return { ticket: t, minutes: Math.round((Date.parse(t.firstResponseDueAt) - before) / 60_000) };
    };

    const before = await due({ clientOrgId: clientId });
    expect(before.minutes).toBe(100);
    await request(http).patch(`/v1/clients/${clientId}`).set(A.auth).send({ slaPolicyId: alien }).expect(409);
    await request(http).patch(`/v1/sla-policies/${alien}`).set(A.auth).send({ name: "x" }).expect(404);
    await request(http).patch(`/v1/clients/${clientId}`).set(A.auth).send({ slaPolicyId: vip }).expect(200);
    expect((await due({ clientOrgId: clientId })).minutes).toBe(10);
    expect((await due({})).minutes).toBe(100);

    const contractId = (await request(http).post("/v1/contracts").set(A.auth)
      .send({ clientOrgId: clientId, code: "C1", name: "AMS", type: "fixed_fee", startsOn: "2026-01-01", slaPolicyId: ams }).expect(201)).body.id;
    expect((await due({ contractId })).minutes).toBe(20);

    // chamado aberto não muda sozinho; ao trocar a prioridade passa a valer o SLA do cliente
    const cur = (await request(http).get(`/v1/tickets/${before.ticket.id}`).set(A.auth).expect(200)).body;
    await request(http).post(`/v1/tickets/${cur.id}/assume`).set(A.auth).expect(200);
    const { version } = (await request(http).get(`/v1/tickets/${cur.id}`).set(A.auth).expect(200)).body;
    const up = await request(http).patch(`/v1/tickets/${cur.id}`).set(A.auth).send({ version, priority: "high" }).expect(200);
    expect(up.body.slaPolicyId).toBe(vip);

    await request(http).patch(`/v1/sla-policies/${vip}`).set(A.auth).send({
      name: "VIP+", targets: targets(15),
      calendar: { name: "Plantão", timezone: "America/Sao_Paulo", hours: { mon: [["00:00", "24:00"]], tue: [["00:00", "24:00"]], wed: [["00:00", "24:00"]], thu: [["00:00", "24:00"]], fri: [["00:00", "24:00"]], sat: [["00:00", "24:00"]], sun: [["00:00", "24:00"]] } },
    }).expect(200);
    expect((await due({ clientOrgId: clientId })).minutes).toBe(15);

    const email = `sla-${randomUUID()}@test.axion`;
    const s = await request(http).post("/v1/auth/signup").send({ tenantName: "Temp", name: "Téc", email, password }).expect(201);
    await owner`INSERT INTO memberships (tenant_id, identity_id, role)
                SELECT ${A.tenantId}, identity_id, 'technician' FROM memberships WHERE tenant_id = ${s.body.tenantId}`;
    const tech = { Authorization: `Bearer ${s.body.token}` };
    await request(http).post("/v1/auth/select-tenant").set(tech).send({ tenantId: A.tenantId }).expect(200);
    await request(http).patch(`/v1/sla-policies/${vip}`).set(tech).send({ name: "x" }).expect(403);
    await request(http).patch(`/v1/clients/${clientId}`).set(tech).send({ slaPolicyId: null }).expect(403);
  });
});
