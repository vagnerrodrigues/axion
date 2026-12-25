import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";

let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
const PASS = "senha-muito-segura-123";
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

beforeAll(async () => {
  process.env.ATTACHMENTS_DIR = await mkdtemp(join(tmpdir(), "axion-prt-"));
  const { createApp } = await import("../dist/app.factory.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
});
afterAll(async () => { await app?.close(); });

describe("Portal do cliente", () => {
  let A: Record<string, string>;
  let C: Record<string, string>;
  let acme = "", ana = "", anaEmail = "", bruno = "", forAna = "", forBruno = "", mine = "";

  beforeAll(async () => {
    const s = await request(http).post("/v1/auth/signup").send({ tenantName: "Prestador Portal", name: "Admin", email: `prt-${randomUUID()}@test.axion`, password: PASS }).expect(201);
    A = bearer(s.body.token);
    acme = (await request(http).post("/v1/clients").set(A).send({ name: "Acme Ltda" }).expect(201)).body.id;
    anaEmail = `ana-${randomUUID()}@acme.com`;
    ana = (await request(http).post(`/v1/clients/${acme}/contacts`).set(A).send({ name: "Ana Souza", email: anaEmail }).expect(201)).body.id;
    bruno = (await request(http).post(`/v1/clients/${acme}/contacts`).set(A).send({ name: "Bruno Lima", email: `bruno-${randomUUID()}@acme.com` }).expect(201)).body.id;
    forAna = (await request(http).post("/v1/tickets").set(A).send({ subject: "Aberto pela equipe para a Ana", contactId: ana }).expect(201)).body.id;
    forBruno = (await request(http).post("/v1/tickets").set(A).send({ subject: "Chamado do Bruno", contactId: bruno }).expect(201)).body.id;
  });

  it("convite da pessoa: link, a pessoa cria a senha e entra como solicitante", async () => {
    const noEmail = (await request(http).post(`/v1/clients/${acme}/contacts`).set(A).send({ name: "Sem Email" }).expect(201)).body.id;
    expect((await request(http).post(`/v1/contacts/${noEmail}/portal-invite`).set(A).expect(400)).body.code).toBe("email_required");
    const first = await request(http).post(`/v1/contacts/${ana}/portal-invite`).set(A).expect(201);
    expect((await request(http).get(`/v1/contacts/${ana}`).set(A).expect(200)).body.portal.status).toBe("invited");
    // um novo convite substitui o anterior
    const inv = await request(http).post(`/v1/contacts/${ana}/portal-invite`).set(A).expect(201);
    await request(http).get(`/v1/auth/invitations/${first.body.token}`).expect(410);
    const prev = await request(http).get(`/v1/auth/invitations/${inv.body.token}`).expect(200);
    expect(prev.body).toMatchObject({ email: anaEmail, role: "requester", existingAccount: false });
    const acc = await request(http).post(`/v1/auth/invitations/${inv.body.token}/accept`).send({ name: "Ana Souza", password: PASS }).expect(201);
    C = bearer(acc.body.token);
    expect((await request(http).get(`/v1/contacts/${ana}`).set(A).expect(200)).body.portal.status).toBe("active");
    expect((await request(http).get("/v1/portal/me").set(C).expect(200)).body.contact).toMatchObject({ id: ana, clientName: "Acme Ltda" });
    expect((await request(http).post(`/v1/contacts/${ana}/portal-invite`).set(A).expect(409)).body.code).toBe("portal_active");
  });

  it("solicitante não acessa a área da equipe", async () => {
    await request(http).get("/v1/tickets").set(C).expect(403);
    await request(http).get(`/v1/tickets/${forAna}`).set(C).expect(403);
    await request(http).get("/v1/clients").set(C).expect(403);
    await request(http).get("/v1/portal/tickets").set(A).expect(403);
  });

  it("vê só os próprios chamados e só mensagens públicas", async () => {
    mine = (await request(http).post("/v1/portal/tickets").set(C).send({ subject: "Erro ao emitir NF-e", description: "Rejeição 539" }).expect(201)).body.id;
    const staffView = await request(http).get(`/v1/tickets/${mine}`).set(A).expect(200);
    expect(staffView.body).toMatchObject({ channel: "portal", contactId: ana, clientOrgId: acme });
    const list = (await request(http).get("/v1/portal/tickets").set(C).expect(200)).body.map((t: { id: string }) => t.id);
    expect(list).toEqual(expect.arrayContaining([mine, forAna]));
    expect(list).not.toContain(forBruno);
    await request(http).get(`/v1/portal/tickets/${forBruno}`).set(C).expect(404);
    await request(http).post(`/v1/portal/tickets/${forBruno}/messages`).set(C).send({ body: "oi" }).expect(404);

    await request(http).post(`/v1/tickets/${mine}/assume`).set(A).expect(200);
    await request(http).post(`/v1/tickets/${mine}/messages`).set(A).send({ body: "nota interna secreta", visibility: "internal" }).expect(201);
    await request(http).post(`/v1/tickets/${mine}/messages`).set(A).send({ body: "Estamos verificando" }).expect(201);
    const t = (await request(http).get(`/v1/portal/tickets/${mine}`).set(C).expect(200)).body;
    expect(t.messages.map((m: { body: string }) => m.body)).toEqual(["Estamos verificando"]);
    expect(JSON.stringify(t)).not.toContain("secreta");
    expect(t).not.toHaveProperty("timeEntries");
    expect(t).not.toHaveProperty("assigneeId");
    // quem respondeu aparece pelo nome (consultor); a própria mensagem do cliente não leva nome
    expect(t.messages[0]).toMatchObject({ mine: false, author: "Admin", authorType: "user" });
    // a leitura do cliente vira o "lida às" da equipe
    const seen = await request(http).get(`/v1/tickets/${mine}`).set(A).expect(200);
    expect(seen.body.requesterReadAt).toEqual(expect.any(String));
  });

  it("resposta do cliente não conta como primeira resposta e reabre o aguardando cliente", async () => {
    const t0 = (await request(http).get(`/v1/tickets/${forAna}`).set(A).expect(200)).body;
    await request(http).post(`/v1/portal/tickets/${forAna}/messages`).set(C).send({ body: "Alguma novidade?" }).expect(201);
    await request(http).post(`/v1/tickets/${forAna}/assume`).set(A).expect(200);
    const t1 = (await request(http).get(`/v1/tickets/${forAna}`).set(A).expect(200)).body;
    expect(t1.firstRespondedAt).toBeNull();
    expect(t1.messages.at(-1)).toMatchObject({ body: "Alguma novidade?", authorType: "contact" });
    await request(http).patch(`/v1/tickets/${forAna}`).set(A).send({ version: t1.version, status: "pending_customer" }).expect(200);
    await request(http).post(`/v1/portal/tickets/${forAna}/messages`).set(C).send({ body: "Segue o print" }).expect(201);
    expect((await request(http).get(`/v1/tickets/${forAna}`).set(A).expect(200)).body.status).toBe("open");
    expect(t0.status).toBe("new");
  });

  describe("anexos", () => {
    const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    const send = (who: Record<string, string>, base: string, name: string, type: string, data: Buffer) =>
      request(http).post(`${base}/attachments?name=${encodeURIComponent(name)}`).set(who).set("Content-Type", "application/octet-stream").set("x-file-type", type).send(data);
    let base = "", staff = "";
    beforeAll(() => { base = `/v1/portal/tickets/${mine}`; staff = `/v1/tickets/${mine}`; });

    it("cliente envia um print sem texto; ele e a equipe veem a miniatura e baixam", async () => {
      const up = await send(C, base, "tela de erro.png", "image/png", PNG).expect(201);
      expect(up.body).toMatchObject({ fileName: "tela de erro.png", contentType: "image/png", sizeBytes: PNG.length });
      await request(http).post(`${base}/messages`).set(C).send({ body: "  " }).expect(400);
      await request(http).post(`${base}/messages`).set(C).send({ attachmentIds: [up.body.id] }).expect(201);
      // já é de uma mensagem: não entra em outra
      await request(http).post(`${base}/messages`).set(C).send({ body: "de novo", attachmentIds: [up.body.id] }).expect(400);
      for (const [who, url] of [[C, base], [A, staff]] as const) {
        const last = (await request(http).get(url).set(who).expect(200)).body.messages.at(-1);
        expect(last.body).toBe("");
        expect(last.attachments).toMatchObject([{ id: up.body.id, contentType: "image/png" }]);
        const img = await request(http).get(`${url}/attachments/${up.body.id}/preview`).set(who).expect(200);
        expect(img.headers["content-type"]).toBe("image/png");
        expect(img.headers["content-security-policy"]).toContain("sandbox");
        expect(img.headers["x-content-type-options"]).toBe("nosniff");
        expect(img.body as Buffer).toEqual(PNG);
        const file = await request(http).get(`${url}/attachments/${up.body.id}`).set(who).expect(200);
        expect(file.headers["content-disposition"]).toContain("attachment");
        expect(file.headers["content-type"]).toBe("application/octet-stream");
      }
    });

    it("arquivo que só diz ser imagem não vira miniatura", async () => {
      const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
      const up = await send(C, base, "logo.svg", "image/svg+xml", svg).expect(201);
      expect(up.body.contentType).toBe("application/octet-stream");
      await request(http).post(`${base}/messages`).set(C).send({ body: "logo", attachmentIds: [up.body.id] }).expect(201);
      expect((await request(http).get(`${base}/attachments/${up.body.id}/preview`).set(C).expect(415)).body.code).toBe("not_an_image");
      await request(http).get(`${base}/attachments/${up.body.id}`).set(C).expect(200);
    });

    it("anexo da equipe: o da resposta pública aparece, o da nota interna não", async () => {
      const open = (await send(A, staff, "passo a passo.pdf", "application/pdf", Buffer.from("%PDF-1.4")).expect(201)).body.id;
      const secret = (await send(A, staff, "margem.png", "image/png", PNG).expect(201)).body.id;
      await request(http).post(`${staff}/messages`).set(A).send({ body: "Segue", attachmentIds: [open] }).expect(201);
      await request(http).post(`${staff}/messages`).set(A).send({ body: "só nossa", visibility: "internal", attachmentIds: [secret] }).expect(201);
      const loose = (await send(A, staff, "rascunho.png", "image/png", PNG).expect(201)).body.id; // ainda sem mensagem
      const t = JSON.stringify((await request(http).get(base).set(C).expect(200)).body);
      expect(t).toContain(open);
      expect(t).not.toContain(secret);
      await request(http).get(`${base}/attachments/${open}`).set(C).expect(200);
      for (const id of [secret, loose]) {
        await request(http).get(`${base}/attachments/${id}`).set(C).expect(404);
        await request(http).get(`${base}/attachments/${id}/preview`).set(C).expect(404);
      }
      // nem dá para o cliente puxar para si o arquivo que a equipe ainda não enviou
      await request(http).post(`${base}/messages`).set(C).send({ body: "x", attachmentIds: [loose] }).expect(400);
    });

    it("chamado de outra pessoa, outra organização e chamado encerrado ficam de fora", async () => {
      await request(http).post(`/v1/tickets/${forBruno}/assume`).set(A).expect(200);
      const other = (await send(A, `/v1/tickets/${forBruno}`, "bruno.png", "image/png", PNG).expect(201)).body.id;
      await request(http).post(`/v1/tickets/${forBruno}/messages`).set(A).send({ body: "Bruno", attachmentIds: [other] }).expect(201);
      await send(C, `/v1/portal/tickets/${forBruno}`, "a.png", "image/png", PNG).expect(404);
      await request(http).get(`/v1/portal/tickets/${forBruno}/attachments/${other}`).set(C).expect(404);
      await request(http).get(`${base}/attachments/${other}`).set(C).expect(404);
      const s = await request(http).post("/v1/auth/signup").send({ tenantName: "Outro Prestador", name: "Beto", email: `prt-${randomUUID()}@test.axion`, password: PASS }).expect(201);
      await request(http).get(`/v1/tickets/${forBruno}/attachments/${other}/preview`).set(bearer(s.body.token)).expect(404);

      const id = (await request(http).post("/v1/portal/tickets").set(C).send({ subject: "Vai fechar" }).expect(201)).body.id;
      await request(http).post(`/v1/tickets/${id}/assume`).set(A).expect(200);
      await request(http).patch(`/v1/tickets/${id}`).set(A).send({ version: 2, status: "cancelled" }).expect(200);
      expect((await send(C, `/v1/portal/tickets/${id}`, "a.png", "image/png", PNG).expect(409)).body.code).toBe("ticket_closed");
    });

    it("teto diário por solicitante", async () => {
      const big = Buffer.alloc(15 * 1024 * 1024);
      let r = await send(C, base, "g.bin", "", big);
      for (let i = 0; i < 14 && r.status === 201; i++) r = await send(C, base, "g.bin", "", big);
      expect(r.status).toBe(429);
      expect(r.body.code).toBe("daily_limit");
    });
  });

  it("pede pelo catálogo, sem ver o aprovador", async () => {
    const item = (await request(http).post("/v1/catalog").set(A).send({ name: "Novo usuário SAP", fields: [{ key: "nome", label: "Nome", type: "text", required: true }] }).expect(201)).body;
    const items = (await request(http).get("/v1/portal/catalog").set(C).expect(200)).body;
    expect(items.find((i: { id: string }) => i.id === item.id)).not.toHaveProperty("approverId");
    expect((await request(http).post(`/v1/portal/catalog/${item.id}/requests`).set(C).send({ answers: {} }).expect(400)).body.code).toBe("invalid_answers");
    const r = await request(http).post(`/v1/portal/catalog/${item.id}/requests`).set(C).send({ answers: { nome: "João" } }).expect(201);
    const t = (await request(http).get(`/v1/portal/tickets/${r.body.id}`).set(C).expect(200)).body;
    expect(t.catalog).toMatchObject({ name: "Novo usuário SAP", answers: { nome: "João" } });
  });

  it("conhecimento: o cliente lê só o que foi publicado para clientes e vale para a empresa dele", async () => {
    const other = (await request(http).post("/v1/clients").set(A).send({ name: "Outra Empresa" }).expect(201)).body.id;
    const article = async (title: string, visibility: "public" | "internal", publish = true) => {
      const { id } = (await request(http).post("/v1/kb/articles").set(A).send({ title, notes: "Reinicie o serviço de emissão.", visibility }).expect(201)).body;
      if (publish) await request(http).patch(`/v1/kb/articles/${id}`).set(A).send({ status: "published" }).expect(200);
      return id as string;
    };
    const open = await article("Rejeição na emissão", "public");
    const internal = await article("Roteiro interno", "internal");
    const draft = await article("Rascunho", "public", false);
    const theirs = await article("Só da outra empresa", "public");
    const owner = postgres(process.env.DATABASE_URL!, { max: 1 });
    await owner`UPDATE kb_articles SET client_org_id = ${other} WHERE id = ${theirs}`;
    await owner.end();

    const list = async (q = "") => (await request(http).get("/v1/portal/knowledge").query(q ? { q } : {}).set(C).expect(200)).body as { id: string }[];
    expect((await list()).map((x) => x.id)).toEqual([open]);
    expect((await list("rejeicao servico")).map((x) => x.id)).toEqual([open]);
    expect(await list("inexistente")).toEqual([]);
    expect((await request(http).get(`/v1/portal/knowledge/${open}`).set(C).expect(200)).body.body).toContain("Reinicie");
    for (const id of [internal, draft, theirs]) await request(http).get(`/v1/portal/knowledge/${id}`).set(C).expect(404);
    await request(http).get("/v1/portal/knowledge").set(A).expect(403);
  });

  it("retirar o acesso encerra a sessão do cliente", async () => {
    await request(http).delete(`/v1/contacts/${ana}/portal-access`).set(A).expect(200);
    const r = await request(http).get("/v1/portal/tickets").set(C);
    expect([401, 403]).toContain(r.status);
    expect((await request(http).get(`/v1/contacts/${ana}`).set(A).expect(200)).body.portal.status).toBe("none");
  });
});

describe("Pessoas: solicitante sem empresa", () => {
  const signup = async () => bearer((await request(http).post("/v1/auth/signup")
    .send({ tenantName: "Pessoas", name: "Admin", email: `pes-${randomUUID()}@test.axion`, password: PASS }).expect(201)).body.token);

  it("aparece como não vinculado, é vinculado a uma empresa e passa a ver o portal dela", async () => {
    const A = await signup();
    const org = (await request(http).post("/v1/clients").set(A).send({ name: "Cliente Um" }).expect(201)).body.id;
    const email = `camila-${randomUUID()}@cliente.com`;
    const inv = await request(http).post("/v1/team/invitations").set(A).send({ email, role: "requester" }).expect(201);
    const C = bearer((await request(http).post(`/v1/auth/invitations/${inv.body.token}/accept`).send({ name: "Camila", password: PASS }).expect(201)).body.token);
    expect((await request(http).get("/v1/portal/me").set(C).expect(200)).body.contact).toBeFalsy();

    const [orphan] = (await request(http).get("/v1/contacts/unlinked").set(A).expect(200)).body;
    expect(orphan).toMatchObject({ email, name: "Camila" });
    await request(http).get("/v1/contacts/unlinked").set(C).expect(403);

    // outro prestador não enxerga nem vincula
    const B = await signup();
    const orgB = (await request(http).post("/v1/clients").set(B).send({ name: "Outro" }).expect(201)).body.id;
    expect((await request(http).get("/v1/contacts/unlinked").set(B).expect(200)).body).toEqual([]);
    await request(http).post("/v1/contacts/link").set(B).send({ identityId: orphan.identityId, clientOrgId: orgB }).expect(404);
    await request(http).post("/v1/contacts/link").set(A).send({ identityId: orphan.identityId, clientOrgId: orgB }).expect(400);

    // cadastro que já existia com o mesmo e-mail é reaproveitado, sem duplicar
    const existing = (await request(http).post(`/v1/clients/${org}/contacts`).set(A).send({ name: "Camila R.", email }).expect(201)).body.id;
    const linked = await request(http).post("/v1/contacts/link").set(A).send({ identityId: orphan.identityId, clientOrgId: org }).expect(201);
    expect(linked.body.id).toBe(existing);
    const list = (await request(http).get("/v1/contacts").set(A).expect(200)).body;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ portalAccess: "active", clientName: "Cliente Um" });
    expect((await request(http).get("/v1/contacts/unlinked").set(A).expect(200)).body).toEqual([]);
    expect((await request(http).get("/v1/portal/me").set(C).expect(200)).body.contact).toMatchObject({ id: existing, clientName: "Cliente Um" });
    await request(http).post("/v1/contacts/link").set(A).send({ identityId: orphan.identityId, clientOrgId: org }).expect(409);
  });

  it("lista mostra convite pendente e sem acesso", async () => {
    const A = await signup();
    const org = (await request(http).post("/v1/clients").set(A).send({ name: "Cliente Dois" }).expect(201)).body.id;
    const make = async (name: string) => (await request(http).post(`/v1/clients/${org}/contacts`).set(A).send({ name, email: `${name}-${randomUUID()}@c.com` }).expect(201)).body.id;
    const a = await make("a"); await make("b");
    await request(http).post(`/v1/contacts/${a}/portal-invite`).set(A).expect(201);
    const list = (await request(http).get("/v1/contacts").set(A).expect(200)).body;
    expect(list.map((p: { portalAccess: string }) => p.portalAccess)).toEqual(["invited", "none"]);
  });
});
