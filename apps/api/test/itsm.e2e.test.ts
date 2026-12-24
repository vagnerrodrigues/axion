import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";

let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
const PASS = "senha-muito-segura-123";
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

async function signup(tenantName: string) {
  const r = await request(http).post("/v1/auth/signup").send({ tenantName, name: "Admin", email: `itsm-${randomUUID()}@test.axion`, password: PASS }).expect(201);
  const auth = bearer(r.body.token);
  const me = await request(http).get("/v1/auth/me").set(auth).expect(200);
  return { auth, id: me.body.identity.id as string };
}
async function addMember(admin: Record<string, string>, role: string) {
  const inv = await request(http).post("/v1/team/invitations").set(admin).send({ email: `itsm-${randomUUID()}@test.axion`, role }).expect(201);
  const acc = await request(http).post(`/v1/auth/invitations/${inv.body.token}/accept`).send({ name: `Pessoa ${role}`, password: PASS }).expect(201);
  const auth = bearer(acc.body.token);
  const me = await request(http).get("/v1/auth/me").set(auth).expect(200);
  return { auth, id: me.body.identity.id as string };
}

beforeAll(async () => {
  const { createApp } = await import("../dist/app.factory.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
});
afterAll(async () => { await app?.close(); });

describe("ITSM", () => {
  let A: Awaited<ReturnType<typeof signup>>;
  let mgr: Awaited<ReturnType<typeof addMember>>;
  let tech: Awaited<ReturnType<typeof addMember>>;
  let itemId = "";
  beforeAll(async () => {
    A = await signup("Prestador ITSM");
    mgr = await addMember(A.auth, "manager");
    tech = await addMember(A.auth, "technician");
  });

  describe("catálogo e requisições", () => {
    it("só gestor cria item; formulário é validado", async () => {
      const body = {
        name: "Acesso à VPN", description: "Libera VPN para um colaborador do cliente", requiresApproval: true, approverId: mgr.id,
        fields: [
          { key: "usuario", label: "Usuário", type: "text", required: true },
          { key: "perfil", label: "Perfil", type: "select", options: ["Padrão", "Admin"], required: true },
          { key: "ate", label: "Válido até", type: "date" },
        ],
      };
      await request(http).post("/v1/catalog").set(tech.auth).send(body).expect(403);
      await request(http).post("/v1/catalog").set(A.auth).send({ ...body, approverId: undefined }).expect(400);
      await request(http).post("/v1/catalog").set(A.auth).send({ ...body, fields: [...body.fields, { key: "usuario", label: "x", type: "text" }] }).expect(400);
      const r = await request(http).post("/v1/catalog").set(mgr.auth).send(body).expect(201);
      itemId = r.body.id;
      const list = await request(http).get("/v1/catalog").set(tech.auth).expect(200);
      expect(list.body.find((i: { id: string }) => i.id === itemId)).toMatchObject({ approverName: "Pessoa manager", requiresApproval: true });
    });

    it("requisição com aprovação: não conclui antes de aprovar", async () => {
      const bad = await request(http).post(`/v1/catalog/${itemId}/requests`).set(tech.auth).send({ answers: { perfil: "Root" } }).expect(400);
      expect(bad.body.errors).toEqual(expect.arrayContaining([{ key: "usuario", code: "required" }, { key: "perfil", code: "invalid_option" }]));
      const r = await request(http).post(`/v1/catalog/${itemId}/requests`).set(tech.auth)
        .send({ answers: { usuario: "joao.silva", perfil: "Padrão", extra: "ignorado" }, details: "Novo analista" }).expect(201);
      expect(r.body).toMatchObject({ type: "service_request", approvalStatus: "pending", subject: "Acesso à VPN" });
      expect(r.body.customFields.answers).toEqual({ usuario: "joao.silva", perfil: "Padrão" });
      const mine = await request(http).get("/v1/approvals/mine").set(mgr.auth).expect(200);
      expect(mine.body.tickets.map((t: { id: string }) => t.id)).toContain(r.body.id);
      await request(http).post(`/v1/tickets/${r.body.id}/assume`).set(tech.auth).expect(200);
      const t = await request(http).get(`/v1/tickets/${r.body.id}`).set(tech.auth).expect(200);
      expect(t.body.catalogItem.name).toBe("Acesso à VPN");
      expect(t.body.approvals[0]).toMatchObject({ approverName: "Pessoa manager", status: "pending" });
      const blocked = await request(http).patch(`/v1/tickets/${r.body.id}`).set(tech.auth).send({ version: t.body.version, status: "resolved" }).expect(409);
      expect(blocked.body.code).toBe("approval_pending");
      await request(http).post(`/v1/approvals/tickets/${r.body.id}`).set(tech.auth).send({ decision: "approved" }).expect(403);
      const ok = await request(http).post(`/v1/approvals/tickets/${r.body.id}`).set(mgr.auth).send({ decision: "approved" }).expect(200);
      expect(ok.body.approvalStatus).toBe("approved");
      await request(http).post(`/v1/approvals/tickets/${r.body.id}`).set(mgr.auth).send({ decision: "approved" }).expect(409);
      const t2 = await request(http).get(`/v1/tickets/${r.body.id}`).set(tech.auth).expect(200);
      await request(http).patch(`/v1/tickets/${r.body.id}`).set(tech.auth).send({ version: t2.body.version, status: "resolved" }).expect(200);
    });

    it("rejeição exige motivo e cancela a requisição", async () => {
      const r = await request(http).post(`/v1/catalog/${itemId}/requests`).set(tech.auth).send({ answers: { usuario: "x", perfil: "Admin" } }).expect(201);
      await request(http).post(`/v1/approvals/tickets/${r.body.id}`).set(mgr.auth).send({ decision: "rejected" }).expect(400);
      const d = await request(http).post(`/v1/approvals/tickets/${r.body.id}`).set(mgr.auth).send({ decision: "rejected", comment: "Perfil admin não permitido" }).expect(200);
      expect(d.body).toMatchObject({ approvalStatus: "rejected", status: "cancelled" });
    });
  });

  describe("problemas", () => {
    it("liga incidentes, exige contorno e causa raiz", async () => {
      const t1 = await request(http).post("/v1/tickets").set(tech.auth).send({ subject: "Lentidão no SAP" }).expect(201);
      const t2 = await request(http).post("/v1/tickets").set(tech.auth).send({ subject: "SAP travando" }).expect(201);
      const p = await request(http).post("/v1/problems").set(tech.auth).send({ title: "Lentidão recorrente no SAP B1", ticketIds: [t1.body.id] }).expect(201);
      expect(p.body.number).toBe(1);
      await request(http).post(`/v1/problems/${p.body.id}/tickets`).set(tech.auth).send({ ticketNumber: t2.body.number }).expect(201);
      await request(http).post(`/v1/problems/${p.body.id}/tickets`).set(tech.auth).send({ ticketNumber: 99999 }).expect(404);
      const k = await request(http).patch(`/v1/problems/${p.body.id}`).set(tech.auth).send({ status: "known_error" }).expect(400);
      expect(k.body.code).toBe("workaround_required");
      await request(http).patch(`/v1/problems/${p.body.id}`).set(tech.auth).send({ status: "known_error", workaround: "Reiniciar o serviço de licença" }).expect(200);
      const rc = await request(http).patch(`/v1/problems/${p.body.id}`).set(tech.auth).send({ status: "resolved" }).expect(400);
      expect(rc.body.code).toBe("root_cause_required");
      const res = await request(http).patch(`/v1/problems/${p.body.id}`).set(tech.auth).send({ status: "resolved", rootCause: "Índice faltando" }).expect(200);
      expect(res.body.resolvedAt).not.toBeNull();
      const g = await request(http).get(`/v1/problems/${p.body.id}`).set(tech.auth).expect(200);
      expect(g.body.incidents).toHaveLength(2);
      const t = await request(http).get(`/v1/tickets/${t1.body.id}`).set(tech.auth).expect(200);
      expect(t.body.problems[0]).toMatchObject({ number: 1, status: "resolved" });
      await request(http).delete(`/v1/problems/${p.body.id}/tickets/${t2.body.id}`).set(tech.auth).expect(204);
      const list = await request(http).get("/v1/problems?q=PRB-1").set(tech.auth).expect(200);
      expect(list.body[0].incidents).toBe(1);
    });
  });

  describe("mudanças e releases", () => {
    let changeId = "", releaseId = "";
    it("normal de risco alto: planos, aprovação de todos, trava de edição", async () => {
      const rel = await request(http).post("/v1/releases").set(mgr.auth).send({ name: "Pacote de dezembro", version: "2026.12" }).expect(201);
      releaseId = rel.body.id;
      const c = await request(http).post("/v1/changes").set(tech.auth).send({ title: "Atualizar SAP B1 para 10.0 FP 2405", risk: "high", releaseId }).expect(201);
      changeId = c.body.id;
      expect(c.body).toMatchObject({ status: "draft", ownerId: tech.id });
      const p = await request(http).post(`/v1/changes/${changeId}/transition`).set(tech.auth).send({ action: "submit", approverIds: [mgr.id] }).expect(400);
      expect(p.body.code).toBe("plans_required");
      await request(http).patch(`/v1/changes/${changeId}`).set(tech.auth).send({ implementationPlan: "Backup, upgrade, testes", rollbackPlan: "Restaurar backup" }).expect(200);
      expect((await request(http).post(`/v1/changes/${changeId}/transition`).set(tech.auth).send({ action: "submit" }).expect(400)).body.code).toBe("approvers_required");
      await request(http).post(`/v1/changes/${changeId}/transition`).set(tech.auth).send({ action: "submit", approverIds: [mgr.id, A.id] }).expect(200);
      expect((await request(http).patch(`/v1/changes/${changeId}`).set(tech.auth).send({ title: "Outro" }).expect(409)).body.code).toBe("change_locked");
      await request(http).post(`/v1/changes/${changeId}/decision`).set(tech.auth).send({ decision: "approved" }).expect(403);
      expect((await request(http).post(`/v1/changes/${changeId}/decision`).set(mgr.auth).send({ decision: "approved" }).expect(200)).body.status).toBe("pending_approval");
      expect((await request(http).post(`/v1/changes/${changeId}/decision`).set(A.auth).send({ decision: "rejected", comment: "Falta janela" }).expect(200)).body.status).toBe("rejected");
      // reenvio zera as decisões
      await request(http).post(`/v1/changes/${changeId}/transition`).set(tech.auth).send({ action: "submit", approverIds: [mgr.id, A.id] }).expect(200);
      const mine = await request(http).get("/v1/approvals/mine").set(A.auth).expect(200);
      expect(mine.body.changes.map((x: { id: string }) => x.id)).toContain(changeId);
      await request(http).post(`/v1/changes/${changeId}/decision`).set(mgr.auth).send({ decision: "approved" }).expect(200);
      expect((await request(http).post(`/v1/changes/${changeId}/decision`).set(A.auth).send({ decision: "approved" }).expect(200)).body.status).toBe("approved");
    });

    it("agenda com janela, aponta conflito, executa e fecha com notas", async () => {
      expect((await request(http).post(`/v1/changes/${changeId}/transition`).set(tech.auth).send({ action: "schedule" }).expect(400)).body.code).toBe("window_required");
      await request(http).patch(`/v1/changes/${changeId}`).set(tech.auth).send({ plannedStart: "2027-01-10T22:00:00Z", plannedEnd: "2027-01-10T20:00:00Z" }).expect(400);
      await request(http).patch(`/v1/changes/${changeId}`).set(tech.auth).send({ plannedStart: "2027-01-10T22:00:00Z", plannedEnd: "2027-01-11T02:00:00Z" }).expect(200);
      await request(http).post(`/v1/changes/${changeId}/transition`).set(tech.auth).send({ action: "schedule" }).expect(200);
      // padrão: pré-aprovada, sem aprovadores; janela sobreposta aparece como conflito
      const std = await request(http).post("/v1/changes").set(tech.auth)
        .send({ title: "Reiniciar servidor de licenças", type: "standard", risk: "low", plannedStart: "2027-01-11T00:00:00Z", plannedEnd: "2027-01-11T01:00:00Z" }).expect(201);
      expect((await request(http).post(`/v1/changes/${std.body.id}/transition`).set(tech.auth).send({ action: "submit" }).expect(200)).body.status).toBe("approved");
      const g = await request(http).get(`/v1/changes/${changeId}`).set(tech.auth).expect(200);
      expect(g.body.conflicts.map((x: { id: string }) => x.id)).toEqual([std.body.id]);
      expect(g.body.release.name).toBe("Pacote de dezembro");
      expect(g.body.approvals.every((a: { status: string }) => a.status === "approved")).toBe(true);

      const pend = await request(http).patch(`/v1/releases/${releaseId}`).set(mgr.auth).send({ status: "released" }).expect(409);
      expect(pend.body.code).toBe("changes_pending");
      await request(http).post(`/v1/changes/${changeId}/transition`).set(tech.auth).send({ action: "complete", closureNotes: "cedo demais" }).expect(409);
      await request(http).post(`/v1/changes/${changeId}/transition`).set(tech.auth).send({ action: "start" }).expect(200);
      await request(http).post(`/v1/changes/${changeId}/transition`).set(tech.auth).send({ action: "cancel" }).expect(409);
      await request(http).post(`/v1/changes/${changeId}/transition`).set(tech.auth).send({ action: "complete" }).expect(400);
      const done = await request(http).post(`/v1/changes/${changeId}/transition`).set(tech.auth).send({ action: "complete", closureNotes: "Upgrade concluído sem incidentes" }).expect(200);
      expect(done.body.status).toBe("completed");
      expect(done.body.actualEnd).not.toBeNull();
      const r = await request(http).patch(`/v1/releases/${releaseId}`).set(mgr.auth).send({ status: "released" }).expect(200);
      expect(r.body.releasedAt).not.toBeNull();
      const list = await request(http).get("/v1/releases").set(tech.auth).expect(200);
      expect(list.body[0]).toMatchObject({ changesTotal: 1, changesDone: 1 });
    });

    it("isolamento entre organizações", async () => {
      const B = await signup("Outro ITSM");
      await request(http).get(`/v1/changes/${changeId}`).set(B.auth).expect(404);
      await request(http).post(`/v1/catalog/${itemId}/requests`).set(B.auth).send({ answers: {} }).expect(404);
      await request(http).post("/v1/changes").set(B.auth).send({ title: "x", releaseId }).expect(409);
    });
  });
});
