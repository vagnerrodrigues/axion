import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";

let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
const PASS = "senha-muito-segura-123";
const email = () => `team-${randomUUID()}@test.axion`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

async function signup(tenantName: string) {
  const e = email();
  const r = await request(http).post("/v1/auth/signup").send({ tenantName, name: "Admin", email: e, password: PASS }).expect(201);
  return { email: e, auth: bearer(r.body.token) };
}

/** Convida e aceita com conta nova; devolve auth já no tenant. */
async function addMember(admin: Record<string, string>, role: string) {
  const e = email();
  const inv = await request(http).post("/v1/team/invitations").set(admin).send({ email: e, role }).expect(201);
  const acc = await request(http).post(`/v1/auth/invitations/${inv.body.token}/accept`)
    .send({ name: `Pessoa ${role}`, password: PASS }).expect(201);
  const me = await request(http).get("/v1/auth/me").set(bearer(acc.body.token)).expect(200);
  return { email: e, auth: bearer(acc.body.token), id: me.body.identity.id as string };
}

beforeAll(async () => {
  const { createApp } = await import("../dist/app.factory.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
});
afterAll(async () => app?.close());

describe("Convites", () => {
  it("conta nova: prévia, aceite, entra no tenant com o papel do convite", async () => {
    const A = await signup("Equipe A");
    const e = email();
    const inv = await request(http).post("/v1/team/invitations").set(A.auth).send({ email: e, role: "technician" }).expect(201);
    expect(inv.body.token).toBeTruthy();

    const list = await request(http).get("/v1/team/invitations").set(A.auth).expect(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0]).not.toHaveProperty("token");

    const prev = await request(http).get(`/v1/auth/invitations/${inv.body.token}`).expect(200);
    expect(prev.body).toMatchObject({ tenantName: "Equipe A", email: e, role: "technician", existingAccount: false });

    await request(http).post(`/v1/auth/invitations/${inv.body.token}/accept`).send({ password: PASS }).expect(400); // sem nome
    await request(http).post(`/v1/auth/invitations/${inv.body.token}/accept`).send({ name: "Téc", password: "curta" }).expect(400);
    const acc = await request(http).post(`/v1/auth/invitations/${inv.body.token}/accept`).send({ name: "Téc", password: PASS }).expect(201);
    const me = await request(http).get("/v1/auth/me").set(bearer(acc.body.token)).expect(200);
    expect(me.body).toMatchObject({ role: "technician", tenant: { name: "Equipe A" } });

    // convite usado não serve mais
    await request(http).get(`/v1/auth/invitations/${inv.body.token}`).expect(410);
    await request(http).post(`/v1/auth/invitations/${inv.body.token}/accept`).send({ name: "Xavier", password: PASS }).expect(410);
    await request(http).get("/v1/auth/invitations/token-que-nao-existe").expect(404);

    const people = await request(http).get("/v1/people").set(A.auth).expect(200);
    expect(people.body.map((p: { name: string }) => p.name)).toContain("Téc");
  });

  it("conta existente: confere a senha e junta o tenant novo", async () => {
    const A = await signup("Origem");
    const B = await signup("Destino");
    const inv = await request(http).post("/v1/team/invitations").set(B.auth).send({ email: A.email, role: "manager" }).expect(201);
    const prev = await request(http).get(`/v1/auth/invitations/${inv.body.token}`).expect(200);
    expect(prev.body.existingAccount).toBe(true);
    await request(http).post(`/v1/auth/invitations/${inv.body.token}/accept`).send({ password: "senha-errada-123" }).expect(401);
    const acc = await request(http).post(`/v1/auth/invitations/${inv.body.token}/accept`).send({ password: PASS }).expect(201);
    const me = await request(http).get("/v1/auth/me").set(bearer(acc.body.token)).expect(200);
    expect(me.body).toMatchObject({ role: "manager", tenant: { name: "Destino" } });
    // e já é membro: convidar de novo dá conflito
    await request(http).post("/v1/team/invitations").set(B.auth).send({ email: A.email, role: "technician" }).expect(409);
  });

  it("convite revogado devolve 410; gerente não convida admin; técnico não convida", async () => {
    const A = await signup("Revoga");
    const inv = await request(http).post("/v1/team/invitations").set(A.auth).send({ email: email(), role: "technician" }).expect(201);
    await request(http).delete(`/v1/team/invitations/${inv.body.id}`).set(A.auth).expect(204);
    await request(http).get(`/v1/auth/invitations/${inv.body.token}`).expect(410);

    const mgr = await addMember(A.auth, "manager");
    await request(http).post("/v1/team/invitations").set(mgr.auth).send({ email: email(), role: "admin" }).expect(403);
    await request(http).post("/v1/team/invitations").set(mgr.auth).send({ email: email(), role: "technician" }).expect(201);
    const tech = await addMember(A.auth, "technician");
    await request(http).post("/v1/team/invitations").set(tech.auth).send({ email: email(), role: "technician" }).expect(403);
  });
});

describe("Membros", () => {
  it("desativar corta o acesso na hora e bloqueia login nesse tenant", async () => {
    const A = await signup("Desativa");
    const tech = await addMember(A.auth, "technician");
    await request(http).get("/v1/tickets").set(tech.auth).expect(200);
    await request(http).patch(`/v1/team/members/${tech.id}`).set(A.auth).send({ active: false }).expect(200);
    const after = await request(http).get("/v1/tickets").set(tech.auth);
    expect([401, 403]).toContain(after.status);
    const login = await request(http).post("/v1/auth/login").send({ email: tech.email, password: PASS });
    expect(login.status === 401 || (login.body.tenants ?? []).length === 0).toBe(true);

    await request(http).patch(`/v1/team/members/${tech.id}`).set(A.auth).send({ active: true }).expect(200);
    const members = await request(http).get("/v1/team/members").set(A.auth).expect(200);
    expect(members.body.find((m: { identityId: string }) => m.identityId === tech.id).deactivatedAt).toBeNull();
  });

  it("não deixa o tenant sem admin; gerente não mexe em admin", async () => {
    const A = await signup("Último admin");
    const me = await request(http).get("/v1/auth/me").set(A.auth).expect(200);
    const adminId = me.body.identity.id;
    const r = await request(http).patch(`/v1/team/members/${adminId}`).set(A.auth).send({ role: "manager" }).expect(409);
    expect(r.body.code).toBe("last_admin");
    await request(http).patch(`/v1/team/members/${adminId}`).set(A.auth).send({ active: false }).expect(409);

    const mgr = await addMember(A.auth, "manager");
    await request(http).patch(`/v1/team/members/${adminId}`).set(mgr.auth).send({ role: "technician" }).expect(403);
    const tech = await addMember(A.auth, "technician");
    await request(http).patch(`/v1/team/members/${tech.id}`).set(mgr.auth).send({ role: "admin" }).expect(403);
    await request(http).patch(`/v1/team/members/${tech.id}`).set(mgr.auth).send({ role: "coordinator" }).expect(200);
  });

  it("um tenant não vê nem altera membros de outro", async () => {
    const A = await signup("Iso A");
    const B = await signup("Iso B");
    const tech = await addMember(A.auth, "technician");
    const list = await request(http).get("/v1/team/members").set(B.auth).expect(200);
    expect(list.body.map((m: { identityId: string }) => m.identityId)).not.toContain(tech.id);
    await request(http).patch(`/v1/team/members/${tech.id}`).set(B.auth).send({ active: false }).expect(404);
    const inv = await request(http).post("/v1/team/invitations").set(A.auth).send({ email: email(), role: "technician" }).expect(201);
    await request(http).delete(`/v1/team/invitations/${inv.body.id}`).set(B.auth).expect(404);
    expect((await request(http).get("/v1/team/invitations").set(B.auth).expect(200)).body).toHaveLength(0);
  });
});

describe("Organização, times e categorias", () => {
  it("admin edita a organização; gerente não", async () => {
    const A = await signup("Org");
    const r = await request(http).patch("/v1/tenant").set(A.auth).send({ name: "Org Renomeada", timezone: "America/Bogota", defaultLocale: "es" }).expect(200);
    expect(r.body).toMatchObject({ name: "Org Renomeada", timezone: "America/Bogota", defaultLocale: "es" });
    await request(http).patch("/v1/tenant").set(A.auth).send({ timezone: "Lua/Base" }).expect(400);
    const mgr = await addMember(A.auth, "manager");
    await request(http).patch("/v1/tenant").set(mgr.auth).send({ name: "Golpe" }).expect(403);
  });

  it("cria e edita times com membros e líderes; cria categorias", async () => {
    const A = await signup("Times");
    const tech = await addMember(A.auth, "technician");
    const t = await request(http).post("/v1/teams").set(A.auth).send({ name: "N1", memberIds: [tech.id], leadIds: [tech.id] }).expect(201);
    let teams = await request(http).get("/v1/teams").set(A.auth).expect(200);
    expect(teams.body[0]).toMatchObject({ name: "N1" });
    expect(JSON.stringify(teams.body[0])).toContain(tech.id);
    await request(http).put(`/v1/teams/${t.body.id}`).set(A.auth).send({ name: "N1 Suporte", memberIds: [] }).expect(200);
    teams = await request(http).get("/v1/teams").set(A.auth).expect(200);
    expect(teams.body[0].name).toBe("N1 Suporte");
    expect(JSON.stringify(teams.body[0])).not.toContain(tech.id);

    const c = await request(http).post("/v1/categories").set(A.auth).send({ name: "Acesso", defaultTeamId: t.body.id, defaultPriority: "high" }).expect(201);
    await request(http).post("/v1/categories").set(A.auth).send({ name: "Senha", parentId: c.body.id }).expect(201);
    await request(http).put(`/v1/categories/${c.body.id}`).set(A.auth).send({ name: "Acessos", parentId: c.body.id }).expect(400);
    const cats = await request(http).get("/v1/categories").set(A.auth).expect(200);
    expect(cats.body.map((x: { name: string }) => x.name).sort()).toEqual(["Acesso", "Senha"]);
    await request(http).post("/v1/categories").set(tech.auth).send({ name: "Não pode" }).expect(403);

    const B = await signup("Times B");
    expect((await request(http).get("/v1/teams").set(B.auth).expect(200)).body).toHaveLength(0);
    await request(http).put(`/v1/teams/${t.body.id}`).set(B.auth).send({ name: "Invadido" }).expect(404);
  });
});

describe("Meu perfil", () => {
  it("atualiza nome e idioma; troca de senha derruba as outras sessões", async () => {
    const A = await signup("Perfil");
    const p = await request(http).patch("/v1/auth/me").set(A.auth).send({ name: "Novo Nome", locale: "en" }).expect(200);
    expect(p.body).toMatchObject({ name: "Novo Nome", locale: "en" });

    const other = await request(http).post("/v1/auth/login").send({ email: A.email, password: PASS }).expect(200);
    const otherAuth = bearer(other.body.token);
    await request(http).get("/v1/auth/me").set(otherAuth).expect(200);

    await request(http).post("/v1/auth/password").set(A.auth).send({ currentPassword: "errada-errada-1", newPassword: "nova-senha-segura-456" }).expect(401);
    await request(http).post("/v1/auth/password").set(A.auth).send({ currentPassword: PASS, newPassword: "curta" }).expect(400);
    await request(http).post("/v1/auth/password").set(A.auth).send({ currentPassword: PASS, newPassword: "nova-senha-segura-456" }).expect(204);

    await request(http).get("/v1/auth/me").set(A.auth).expect(200);
    await request(http).get("/v1/auth/me").set(otherAuth).expect(401);
    await request(http).post("/v1/auth/login").send({ email: A.email, password: PASS }).expect(401);
    await request(http).post("/v1/auth/login").send({ email: A.email, password: "nova-senha-segura-456" }).expect(200);
  });
});
