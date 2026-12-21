import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";

let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
let monitor: { pollOnce: (f?: () => Promise<string>) => Promise<{ authorizer: string; service: string; from: string | null; to: string }[]> };
const PASS = "senha-muito-segura-123";
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

async function signup(tenantName: string) {
  const r = await request(http).post("/v1/auth/signup").send({ tenantName, name: "Admin", email: `ops-${randomUUID()}@test.axion`, password: PASS }).expect(201);
  return bearer(r.body.token);
}
async function addMember(admin: Record<string, string>, role: string) {
  const inv = await request(http).post("/v1/team/invitations").set(admin).send({ email: `ops-${randomUUID()}@test.axion`, role }).expect(201);
  const acc = await request(http).post(`/v1/auth/invitations/${inv.body.token}/accept`).send({ name: `Pessoa ${role}`, password: PASS }).expect(201);
  return bearer(acc.body.token);
}

beforeAll(async () => {
  const { createApp } = await import("../dist/app.factory.js");
  const { SefazMonitor } = await import("../dist/ops/ops.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
  monitor = app.get(SefazMonitor);
});
afterAll(async () => { await app?.close(); });

describe("Observabilidade: SEFAZ NF-e", () => {
  it("coletor grava o estado e registra só as mudanças", async () => {
    await monitor.pollOnce(async () => fixture("sefaz-ok.html"));
    const changes = await monitor.pollOnce(async () => fixture("sefaz-degraded.html"));
    expect(changes).toEqual(expect.arrayContaining([
      { authorizer: "SP", service: "authorization", from: "green", to: "yellow" },
      { authorizer: "SVRS", service: "authorization", from: "green", to: "red" },
    ]));
    expect(changes.every((c) => c.from !== c.to)).toBe(true);
    // mesma leitura de novo: nada muda
    expect(await monitor.pollOnce(async () => fixture("sefaz-degraded.html"))).toEqual([]);
    // falha de leitura não derruba nada e fica registrada
    expect(await monitor.pollOnce(async () => { throw new Error("timeout"); })).toEqual([]);
  });

  it("painel interno para a equipe, filtrado por UF", async () => {
    const admin = await signup("Prestador Ops");
    const tech = await addMember(admin, "technician");
    await request(http).get("/v1/ops/sefaz").expect(401);
    // última coleta falhou (teste anterior): o painel mostra, mas o estado vem da última boa
    await monitor.pollOnce(async () => fixture("sefaz-degraded.html"));
    const all = await request(http).get("/v1/ops/sefaz?ufs=").set(tech).expect(200);
    expect(all.body.lastPoll).toMatchObject({ ok: true, sourceCheckedAt: "2026-12-21T01:36:30.000Z" });
    expect(all.body.authorizers.map((a: { code: string }) => a.code)).toEqual(expect.arrayContaining(["SP", "SVRS", "SVC-AN", "SVC-RS"]));
    const svrs = all.body.authorizers.find((a: { code: string }) => a.code === "SVRS");
    expect(svrs).toMatchObject({ kind: "virtual", overall: "red", services: { authorization: { status: "red" } } });
    expect(svrs.ufs).toContain("SC");
    expect(all.body.incidents.find((i: { authorizer: string; status: string }) => i.authorizer === "SVRS" && i.status === "red")?.services)
      .toEqual(expect.arrayContaining(["authorization", "authorization_result"]));

    const sc = await request(http).get("/v1/ops/sefaz?ufs=SC").set(tech).expect(200);
    expect(sc.body.authorizers.map((a: { code: string }) => a.code).sort()).toEqual(["SVC-AN", "SVRS"]);
    expect(sc.body.filterUfs).toEqual(["SC"]);
  });

  it("página pública de status: gestor configura, cliente vê sem login", async () => {
    const admin = await signup("Consultoria Status");
    const tech = await addMember(admin, "technician");
    const slug = `cs-${randomUUID().slice(0, 8)}`;
    expect((await request(http).get("/v1/ops/status-page").set(admin).expect(200)).body).toEqual({});
    await request(http).put("/v1/ops/status-page").set(tech).send({ slug, enabled: true, ufs: ["SP"] }).expect(403);
    await request(http).put("/v1/ops/status-page").set(admin).send({ slug: "Não Vale!", enabled: true, ufs: ["SP"] }).expect(400);
    await request(http).put("/v1/ops/status-page").set(admin).send({ slug, enabled: true, ufs: ["XX"] }).expect(400);

    // desligada: não existe para o público
    await request(http).put("/v1/ops/status-page").set(admin).send({ slug, enabled: false, ufs: ["SP", "SC"] }).expect(200);
    await request(http).get(`/v1/public/status/${slug}`).expect(404);

    const saved = await request(http).put("/v1/ops/status-page").set(admin).send({ slug, enabled: true, title: "Status NF-e dos clientes", ufs: ["SC", "SP", "SP"] }).expect(200);
    expect(saved.body).toMatchObject({ slug, enabled: true, ufs: ["SC", "SP"] });
    const pub = await request(http).get(`/v1/public/status/${slug.toUpperCase()}`).expect(200);
    expect(pub.body).toMatchObject({ title: "Status NF-e dos clientes", organization: "Consultoria Status", ufs: ["SC", "SP"] });
    expect(pub.body.authorizers.map((a: { code: string }) => a.code).sort()).toEqual(["SP", "SVC-AN", "SVRS"]);
    expect(pub.body.lastPoll.error).toBeNull();
    expect(pub.body).not.toHaveProperty("watchedUfs");

    // sem ?ufs, a tela interna usa as UFs da página
    const mine = await request(http).get("/v1/ops/sefaz").set(tech).expect(200);
    expect(mine.body.watchedUfs).toEqual(["SC", "SP"]);
    expect(mine.body.filterUfs).toEqual(["SC", "SP"]);

    // endereço já usado por outra organização
    const other = await signup("Outra Consultoria");
    const dup = await request(http).put("/v1/ops/status-page").set(other).send({ slug, enabled: true, ufs: [] }).expect(409);
    expect(dup.body.code).toBe("duplicate");
    await request(http).get("/v1/public/status/nao-existe-xyz").expect(404);
    await request(http).get("/v1/public/status/..%2Fx").expect(404);
  });
});
