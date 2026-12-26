import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";

let app: INestApplication;
let http: ReturnType<INestApplication["getHttpServer"]>;
let worker: { runOnce(): Promise<number> };
let dir = "";
const owner = postgres(process.env.DATABASE_URL!, { max: 1 });
interface Session { tenantId: string; auth: { Authorization: string } }

async function signup(tenantName: string): Promise<Session> {
  const r = await request(http).post("/v1/auth/signup")
    .send({ tenantName, name: "Admin", email: `lab-${randomUUID()}@test.axion`, password: "senha-muito-segura-123" }).expect(201);
  return { tenantId: r.body.tenantId, auth: { Authorization: `Bearer ${r.body.token}` } };
}
const get = (s: Session, path: string) => request(http).get(`/v1/ai/center${path}`).set(s.auth).expect(200).then((r) => r.body);
const run = (s: Session, body: object, status = 201) => request(http).post("/v1/ai/center/lab/runs").set(s.auth).send(body).expect(status).then((r) => r.body);
const rate = (s: Session, id: string, verdict: string, status = 204) => request(http).patch(`/v1/ai/center/lab/runs/${id}`).set(s.auth).send({ verdict, comment: "ok" }).expect(status);
const publish = (s: Session, id: string, status = 204) => request(http).post(`/v1/ai/center/lab/runs/${id}/publish`).set(s.auth).expect(status);

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "lab-"));
  process.env.ATTACHMENTS_DIR = dir;
  const { createApp } = await import("../dist/app.factory.js");
  const { KbDocumentWorker } = await import("../dist/kb/documents.js");
  app = await createApp();
  await app.init();
  http = app.getHttpServer();
  worker = app.get(KbDocumentWorker);
});
afterAll(async () => { await app?.close(); await owner.end(); await rm(dir, { recursive: true, force: true }); });

describe("Laboratório", () => {
  it("testa rascunho e documento sem mudar o que vale; só publica depois de aprovado", async () => {
    const [A, B] = [await signup("Lab A"), await signup("Lab B")];
    await request(http).put("/v1/ai/center/config/behavior/global?draft=true").set(A.auth).send({ instructions: "Peça o XML." }).expect(200);
    const { id: docId } = (await request(http).post("/v1/kb/documents/upload").query({ name: "nfe.txt" }).set(A.auth)
      .set("Content-Type", "application/octet-stream").send(Buffer.from("Rejeição 539: duplicidade de NF-e.")).expect(201)).body as { id: string };
    while (await worker.runOnce());

    const options = await get(A, "/lab/options");
    expect(options.versions).toMatchObject([{ kind: "behavior", key: "global", version: 1, draft: true }]);
    expect(options.documents.map((d: { id: string }) => d.id)).toEqual([docId]);

    const drafts = [{ kind: "behavior", key: "global", version: 1 }];
    const { id } = await run(A, { audience: "staff", question: "nota rejeitada 539", drafts, documents: [docId] });
    const [item] = (await get(A, "/lab/runs")).items;
    expect(item).toMatchObject({ id, audience: "staff", status: "succeeded", verdict: null, publishedAt: null });
    expect(item.setup).toMatchObject({ drafts, documentTitles: ["nfe"] });
    expect(item.trace.applied).toContain("nfe");
    // Nada mudou fora do teste, e teste não conta como atendimento.
    expect((await get(A, "/behavior/preview?module=staff")).text).toBe("");
    expect((await get(A, "")).totals.runs).toBe(0);

    expect((await publish(A, id, 409)).body.code).toBe("not_approved");
    await rate(A, id, "partial");
    await publish(A, id, 409);
    await rate(A, id, "correct");
    await publish(A, id);
    expect((await get(A, "/behavior/preview?module=staff")).text).toContain("Peça o XML.");
    expect((await request(http).get(`/v1/kb/documents/${docId}`).set(A.auth).expect(200)).body.articleStatus).toBe("published");
    expect((await publish(A, id, 409)).body.code).toBe("already_published");

    // Outra organização não vê, não avalia, não publica e não usa versões nem documentos daqui.
    expect((await get(B, "/lab/runs")).items).toEqual([]);
    await rate(B, id, "correct", 404);
    await publish(B, id, 404);
    await run(B, { audience: "staff", question: "nota rejeitada", documents: [docId] }, 404);
    await run(B, { audience: "staff", question: "nota rejeitada", drafts }, 404);
  });

  it("simula triagem; portal exige solicitante; habilidade restrita ao teste; técnico não entra", async () => {
    const A = await signup("Lab C");
    const { id } = await run(A, { audience: "triage", question: "Sistema parado", description: "Ninguém consegue faturar." });
    const item = (await get(A, "/lab/runs")).items.find((r: { id: string }) => r.id === id);
    expect(item.trace.triage.priority).toBeTruthy();
    expect((await run(A, { audience: "portal", question: "nota parada" }, 400)).code).toBe("contact_required");
    const tickets = (await request(http).get("/v1/tickets").set(A.auth).expect(200)).body;
    expect(tickets.items).toEqual([]);
    await owner`UPDATE memberships SET role = 'technician' WHERE tenant_id = ${A.tenantId}`;
    await run(A, { audience: "staff", question: "olá tudo" }, 403);
  });
});
