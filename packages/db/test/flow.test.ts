import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  aiApprovals, aiRuns, apiTokens, createDb, flowAccess, flowEvents, flowFiles, flowHooks, flowInstances, flowJobs, flows, flowSteps, flowVersions, formRecordEvents, formRecords, forms, formVersions, identities, memberships, notifications, teams, tenants, ticketMessages, tickets, webhookDeliveries, webhookEndpoints, withContext,
} from "../src/index.js";
import { APP_URL, OWNER_URL } from "./env.js";

const { db, close } = createDb(APP_URL, { max: 3 });
const owner = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
afterAll(async () => { await owner`DELETE FROM flow_events`; await owner`DELETE FROM flow_jobs`; await close(); await owner.end(); });

async function pgError(p: Promise<unknown>) {
  try { await p; } catch (e) { const err = e as { cause?: { message?: string }; message?: string }; return err.cause?.message ?? err.message ?? ""; }
  return "";
}

/** Organização com um fluxo ativo (gatilho informado), uma execução e um trabalho de cada tabela. */
async function seed(label: string, trigger = "ticket.status_changed", config: Record<string, unknown> = {}) {
  const tenantId = randomUUID();
  const [me] = await db.insert(identities).values({ email: `${label}-${tenantId}@test.axion`, name: label }).returning();
  return withContext(db, { tenantId, identityId: me!.id }, async (tx) => {
    await tx.insert(tenants).values({ id: tenantId, name: label, slug: `flow-${tenantId}` });
    await tx.insert(memberships).values({ tenantId, identityId: me!.id, role: "admin" });
    const [ticket] = await tx.insert(tickets).values({ tenantId, subject: label, createdByType: "system" }).returning();
    const [flow] = await tx.insert(flows).values({ tenantId, name: label, draftXml: "<x/>" }).returning();
    const [version] = await tx.insert(flowVersions).values({ tenantId, flowId: flow!.id, version: 1, xml: "<x/>", triggerType: trigger, triggerConfig: config }).returning();
    await tx.update(flows).set({ status: "active", activeVersionId: version!.id, triggerType: trigger, triggerConfig: config }).where(eq(flows.id, flow!.id));
    const [inst] = await tx.insert(flowInstances).values({ tenantId, flowId: flow!.id, versionId: version!.id, ticketId: ticket!.id, triggerType: trigger, state: {} }).returning();
    await tx.insert(flowJobs).values({ tenantId, instanceId: inst!.id, ticketId: ticket!.id, tokenId: "t1", nodeId: "A", kind: "action", status: "queued", runAfter: new Date() });
    await tx.insert(flowSteps).values({ tenantId, instanceId: inst!.id, nodeId: "A", event: "entered" });
    await tx.insert(notifications).values({ tenantId, identityId: me!.id, kind: "flow.notify", title: "oi", link: "/tickets/1" });
    const [endpoint] = await tx.insert(webhookEndpoints).values({ tenantId, name: "ERP", url: "https://erp.test", secretSealed: "v1.x" }).returning();
    await tx.insert(webhookDeliveries).values({ tenantId, endpointId: endpoint!.id, event: "ping" });
    await tx.insert(apiTokens).values({ tenantId, identityId: me!.id, name: label, hint: "abcd", tokenHash: `tok-${tenantId}`, scopes: ["tickets:read"] });
    await tx.insert(flowHooks).values({ tenantId, flowId: flow!.id, tokenHash: `hook-${tenantId}`, hint: "abcd" });
    await tx.insert(flowAccess).values({ tenantId, flowId: flow!.id, linkKey: `link-${tenantId}`, link: true });
    await tx.insert(flowFiles).values({ tenantId, instanceId: inst!.id, fileName: "a.pdf", contentType: "application/pdf", sizeBytes: 1, storageKey: `${tenantId}/flow/a`, sha256: "0".repeat(64), uploadedBy: me!.id });
    await tx.insert(flowEvents).values({ tenantId, type: trigger, ticketId: ticket!.id });
    const [form] = await tx.insert(forms).values({ tenantId, name: label, draft: { fields: [] } }).returning();
    const [formVersion] = await tx.insert(formVersions).values({ tenantId, formId: form!.id, version: 1, spec: { fields: [] } }).returning();
    const [record] = await tx.insert(formRecords).values({ tenantId, formId: form!.id, versionId: formVersion!.id, number: 1, title: label, data: {}, uniqueValue: "1" }).returning();
    await tx.insert(formRecordEvents).values({ tenantId, recordId: record!.id, event: "created" });
    return { formId: form!.id, formVersionId: formVersion!.id, recordId: record!.id, tenantId, identityId: me!.id, ticketId: ticket!.id, flowId: flow!.id, versionId: version!.id, instanceId: inst!.id, endpointId: endpoint!.id };
  });
}
type S = Awaited<ReturnType<typeof seed>>;
const as = <T>(s: S, fn: Parameters<typeof withContext<T>>[2]) => withContext(db, { tenantId: s.tenantId }, fn);
const claim = (fn: string) => withContext(db, {}, (tx) => tx.execute(sql`SELECT * FROM ${sql.identifier(fn)}(50)`)) as unknown as Promise<{ id: string; tenant_id: string; attempts: number }[]>;
const events = (s: S) => owner`SELECT type, payload, depth, origin_flow_id FROM flow_events WHERE tenant_id = ${s.tenantId} ORDER BY id`;

let A: S;
let B: S;
beforeAll(async () => { A = await seed("flow-a"); B = await seed("flow-b"); });

describe("Flow: isolamento", () => {
  for (const [name, table] of Object.entries({ apiTokens, flowAccess, flowFiles, flowHooks, webhookDeliveries, notifications, webhookEndpoints, flows, flowVersions, flowEvents, flowInstances, flowJobs, flowSteps, forms, formVersions, formRecords, formRecordEvents })) {
    it(`${name}: cada organização só enxerga as próprias linhas; sem contexto, nada`, async () => {
      const rows = await as(A, (tx) => tx.select().from(table));
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((r) => r.tenantId === A.tenantId)).toBe(true);
      expect(await withContext(db, {}, (tx) => tx.select().from(table))).toEqual([]);
    });
  }

  it("não aponta para fluxo, versão, chamado nem pessoa de outra organização", async () => {
    const ins = (v: Partial<typeof flowInstances.$inferInsert>) => pgError(as(A, (tx) => tx.insert(flowInstances)
      .values({ tenantId: A.tenantId, flowId: A.flowId, versionId: A.versionId, triggerType: "manual", state: {}, ...v })));
    expect(await ins({ flowId: B.flowId })).toMatch(/foreign key/);
    expect(await ins({ versionId: B.versionId })).toMatch(/foreign key/);
    expect(await ins({ ticketId: B.ticketId })).toMatch(/foreign key/);
    expect(await pgError(as(A, (tx) => tx.insert(notifications).values({ tenantId: A.tenantId, identityId: B.identityId, kind: "x", title: "x" })))).toMatch(/foreign key/);
    expect(await pgError(as(A, (tx) => tx.insert(flows).values({ tenantId: B.tenantId, name: "x", draftXml: "x" })))).toMatch(/row-level security/);
  });

  it("versão publicada e histórico não mudam; aviso só muda a leitura; link só interno", async () => {
    expect(await pgError(as(A, (tx) => tx.update(flowVersions).set({ xml: "y" })))).toMatch(/permission denied/);
    expect(await pgError(as(A, (tx) => tx.delete(flowSteps)))).toMatch(/permission denied/);
    expect(await pgError(as(A, (tx) => tx.update(notifications).set({ title: "y" })))).toMatch(/permission denied/);
    for (const link of ["https://mau.test", "//mau.test", "/\\mau.test"])
      expect(await pgError(as(A, (tx) => tx.insert(notifications).values({ tenantId: A.tenantId, identityId: A.identityId, kind: "x", title: "x", link })))).toMatch(/check constraint/);
  });

  it("uma execução em andamento por fluxo e chamado; depois de terminar, pode outra", async () => {
    const again = () => pgError(as(A, (tx) => tx.insert(flowInstances).values({ tenantId: A.tenantId, flowId: A.flowId, versionId: A.versionId, ticketId: A.ticketId, triggerType: "manual", state: {} })));
    expect(await again()).toMatch(/one_running/);
    await owner`UPDATE flow_instances SET status = 'failed' WHERE id = ${A.instanceId}`;
    expect(await again()).toBe("");
  });
});

describe("Flow: eventos do Desk", () => {
  beforeEach(async () => { await owner`DELETE FROM flow_events`; });

  it("mudança de status vira evento só para quem tem fluxo nesse gatilho", async () => {
    const C = await seed("flow-c", "ticket.message_added");
    await owner`DELETE FROM flow_events`;
    for (const s of [B, C]) await as(s, (tx) => tx.update(tickets).set({ status: "open", priority: "high" }).where(eq(tickets.id, s.ticketId)));
    expect((await events(B)).map((e) => [e.type, e.payload])).toEqual([["ticket.status_changed", { from: "new", to: "open" }]]);
    expect(await events(C)).toEqual([]);
    await as(C, (tx) => tx.insert(ticketMessages).values({ tenantId: C.tenantId, ticketId: C.ticketId, authorType: "contact", body: "oi" }));
    expect((await events(C))[0]).toMatchObject({ type: "ticket.message_added", payload: { from: "customer", visibility: "public" } });
  });

  it("mudança feita por um fluxo leva a origem e a profundidade", async () => {
    await as(B, async (tx) => {
      await tx.execute(sql`SELECT set_config('app.flow_id', ${B.flowId}, true), set_config('app.flow_depth', '2', true)`);
      await tx.update(tickets).set({ status: "on_hold" }).where(eq(tickets.id, B.ticketId));
    });
    expect((await events(B))[0]).toMatchObject({ depth: 2, origin_flow_id: B.flowId });
  });

  it("varredura marca estouro sem mudar a versão, audita, avisa antes do prazo uma vez só e ignora pausado", async () => {
    const W = await seed("flow-w", "sla.warning", { kind: "resolution", minutesBefore: 60 });
    const X = await seed("flow-x", "sla.breached", { kind: "any" });
    await owner`DELETE FROM flow_events`;
    await owner`UPDATE tickets SET resolution_due_at = now() + interval '30 minutes' WHERE id = ${W.ticketId}`;
    await owner`UPDATE tickets SET resolution_due_at = now() - interval '1 minute' WHERE id = ${X.ticketId}`;
    const [antes] = await owner`SELECT version FROM tickets WHERE id = ${X.ticketId}`;
    const sweep = () => withContext(db, {}, (tx) => tx.execute(sql`SELECT flow_sla_sweep()`));
    await sweep(); await sweep();
    const [depois] = await owner`SELECT version, resolution_breached FROM tickets WHERE id = ${X.ticketId}`;
    expect(depois).toEqual({ version: antes!.version, resolution_breached: true });
    expect((await owner`SELECT actor_type, metadata->>'kind' AS kind FROM audit_events WHERE tenant_id = ${X.tenantId} AND action = 'ticket.sla_breached'`).map((r) => ({ ...r }))).toEqual([{ actor_type: "system", kind: "resolution" }]);
    expect((await events(X)).map((e) => e.type)).toEqual(["sla.breached"]);
    expect((await events(W)).map((e) => e.type)).toEqual(["sla.warning"]);
    const P = await seed("flow-p", "sla.warning", { kind: "resolution", minutesBefore: 60 });
    await owner`DELETE FROM flow_events`;
    await owner`UPDATE tickets SET resolution_due_at = now() + interval '5 minutes', status = 'pending_customer' WHERE id = ${P.ticketId}`;
    await sweep();
    expect(await events(P)).toEqual([]);
  });

  it("decisão da IA devolve o andamento ao fluxo", async () => {
    await as(B, async (tx) => {
      const [run] = await tx.insert(aiRuns).values({ tenantId: B.tenantId, kind: "flow_proposal", targetType: "ticket", targetId: B.ticketId, provider: "mock", model: "m", promptVersion: "1", status: "succeeded" }).returning();
      const [ap] = await tx.insert(aiApprovals).values({ tenantId: B.tenantId, runId: run!.id, action: "flow.apply", targetType: "ticket", targetId: B.ticketId, payload: {} }).returning();
      const [job] = await tx.insert(flowJobs).values({ tenantId: B.tenantId, instanceId: B.instanceId, ticketId: B.ticketId, tokenId: "t9", nodeId: "AI", kind: "approval", status: "waiting", approvalId: ap!.id }).returning();
      await tx.update(aiApprovals).set({ status: "rejected", decidedAt: new Date(), decidedBy: B.identityId, reason: "não" }).where(eq(aiApprovals.id, ap!.id));
      const [after] = await tx.select().from(flowJobs).where(eq(flowJobs.id, job!.id));
      expect(after).toMatchObject({ status: "queued", output: { decision: "rejected", by: B.identityId, reason: "não" } });
    });
  });
});

describe("Flow: fila", () => {
  it("duas réplicas não pegam o mesmo; execução parada e organização suspensa não andam; reserva vencida volta", async () => {
    await owner`DELETE FROM flow_jobs`;
    const C = await seed("fila-c");
    const D = await seed("fila-d");
    const E = await seed("fila-e");
    await owner`UPDATE flow_instances SET status = 'failed' WHERE id = ${D.instanceId}`;
    await owner`UPDATE tenants SET status = 'suspended', suspended_at = now() WHERE id = ${E.tenantId}`;
    const [x, y] = await Promise.all([claim("flow_jobs_claim"), claim("flow_jobs_claim")]);
    expect([...x, ...y].map((j) => j.tenant_id)).toEqual([C.tenantId]);
    expect(await claim("flow_jobs_claim")).toHaveLength(0);
    await owner`UPDATE flow_jobs SET run_after = now() - interval '1 second' WHERE tenant_id = ${C.tenantId}`;
    expect((await claim("flow_jobs_claim"))[0]).toMatchObject({ tenant_id: C.tenantId, attempts: 2 });
  });

  it("tarefa atrasada sai uma vez só", async () => {
    await as(B, (tx) => tx.insert(flowJobs).values({ tenantId: B.tenantId, instanceId: B.instanceId, tokenId: "late", nodeId: "T", kind: "task", status: "waiting", dueAt: new Date(Date.now() - 1000) }));
    expect((await claim("flow_tasks_overdue")).map((r) => r.tenant_id)).toEqual([B.tenantId]);
    expect(await claim("flow_tasks_overdue")).toHaveLength(0);
  });

  it("expurgo da organização leva tudo do Flow junto", async () => {
    const P = await seed("purge");
    await owner`DELETE FROM tenants WHERE id = ${P.tenantId}`.catch(async () => { // auditoria é append-only fora do expurgo
      await owner.begin(async (t) => { await t`SELECT set_config('axion.purging_tenant', ${P.tenantId}, true)`; await t`DELETE FROM tenants WHERE id = ${P.tenantId}`; });
    });
    expect((await owner`SELECT count(*)::int AS n FROM flow_instances WHERE tenant_id = ${P.tenantId}`)[0]!.n).toBe(0);
  });
});

describe("Integrações", () => {
  const call = async (fn: string, arg: string) => (await withContext(db, {}, (tx) => tx.execute(sql`SELECT * FROM ${sql.identifier(fn)}(${arg})`))) as unknown as Record<string, unknown>[];

  it("não liga token, endereço nem envio a cadastro de outra organização", async () => {
    expect(await pgError(as(A, (tx) => tx.insert(apiTokens).values({ tenantId: A.tenantId, identityId: B.identityId, name: "x", hint: "x", tokenHash: randomUUID(), scopes: ["tickets:read"] })))).toMatch(/foreign key/);
    expect(await pgError(as(A, (tx) => tx.insert(webhookDeliveries).values({ tenantId: A.tenantId, endpointId: B.endpointId, event: "ping" })))).toMatch(/foreign key/);
    expect(await pgError(as(A, (tx) => tx.insert(webhookDeliveries).values({ tenantId: B.tenantId, endpointId: B.endpointId, event: "ping" })))).toMatch(/row-level security/);
    await as(A, (tx) => tx.delete(flowHooks).where(eq(flowHooks.flowId, B.flowId)));
    expect((await owner`SELECT 1 FROM flow_hooks WHERE flow_id = ${B.flowId}`).length).toBe(1);
  });

  it("escopo e dono do token não mudam; revogado ou vencido não resolve", async () => {
    expect(await pgError(as(A, (tx) => tx.update(apiTokens).set({ scopes: ["tickets:write"] })))).toMatch(/permission denied/);
    const hash = `tok-${A.tenantId}`;
    expect(await call("api_token_resolve", hash)).toMatchObject([{ tenant_id: A.tenantId, identity_id: A.identityId, scopes: ["tickets:read"] }]);
    await owner`UPDATE api_tokens SET expires_at = now() - interval '1 second' WHERE token_hash = ${hash}`;
    expect(await call("api_token_resolve", hash)).toHaveLength(0);
    await owner`UPDATE api_tokens SET expires_at = NULL WHERE token_hash = ${hash}`;
    await as(A, (tx) => tx.update(apiTokens).set({ revokedAt: new Date() }));
    expect(await call("api_token_resolve", hash)).toHaveLength(0);
    expect(await call("api_token_resolve", `tok-${B.tenantId}`)).toHaveLength(1); // a revogação ficou na organização A
    expect(await call("flow_hook_resolve", `hook-${B.tenantId}`)).toEqual([{ tenant_id: B.tenantId, flow_id: B.flowId }]);
  });

  it("evento vira envio só para o destino que assinou, na própria organização", async () => {
    await owner`DELETE FROM webhook_deliveries`;
    await as(A, (tx) => tx.update(webhookEndpoints).set({ events: ["ticket.updated"] }));
    for (const s of [A, B]) await as(s, (tx) => tx.update(tickets).set({ priority: "critical", status: "open" }).where(eq(tickets.id, s.ticketId)));
    const rows = await owner`SELECT tenant_id, event, payload FROM webhook_deliveries`;
    expect(rows).toMatchObject([{ tenant_id: A.tenantId, event: "ticket.updated", payload: { changes: { priority: { to: "critical" } } } }]);
    expect(await pgError(as(A, (tx) => tx.update(webhookEndpoints).set({ events: ["qualquer"] })))).toMatch(/check constraint/);
    const [x, y] = await Promise.all([claim("webhook_deliveries_claim"), claim("webhook_deliveries_claim")]);
    expect([...x, ...y]).toHaveLength(1);
  });
});

describe("casos de processo (migração 0024)", () => {
  it("numera por organização, sem numerar automação, e o tipo é restrito", async () => {
    const add = (s: S, triggerType: string) => as(s, async (tx) => (await tx.insert(flowInstances).values({ tenantId: s.tenantId, flowId: s.flowId, versionId: s.versionId, triggerType, title: "Caso", state: {} }).returning({ n: flowInstances.number }))[0]!.n);
    expect([await add(A, "form.submitted"), await add(A, "form.submitted"), await add(B, "form.submitted"), await add(A, "manual")]).toEqual([1, 2, 1, null]);
    expect(await as(B, (tx) => tx.select({ id: flowInstances.id }).from(flowInstances).where(eq(flowInstances.tenantId, A.tenantId)))).toEqual([]);
    expect(await pgError(as(A, (tx) => tx.update(flows).set({ kind: "outro" as never }).where(eq(flows.id, A.flowId))))).toMatch(/flows_kind_check/);
  });
});

describe("raias, equipes e arquivos (migração 0025)", () => {
  it("tarefa e arquivo não apontam para outra organização", async () => {
    const [team] = await as(B, (tx) => tx.insert(teams).values({ tenantId: B.tenantId, name: "Financeiro" }).returning());
    expect(await pgError(as(A, (tx) => tx.insert(flowJobs).values({ tenantId: A.tenantId, instanceId: A.instanceId, tokenId: "equipe", nodeId: "T", kind: "task", status: "waiting", assigneeTeamId: team!.id })))).toMatch(/foreign key/);
    const file = (s: S, instanceId: string | null, key = "x") => ({ tenantId: s.tenantId, instanceId, fileName: "x", contentType: "x/y", sizeBytes: 1, storageKey: key, sha256: "0".repeat(64), uploadedBy: s.identityId });
    expect(await pgError(as(A, (tx) => tx.insert(flowFiles).values(file(A, B.instanceId))))).toMatch(/foreign key/);
    expect(await pgError(as(A, (tx) => tx.insert(flowFiles).values(file(B, null))))).toMatch(/row-level security/);
    expect(await pgError(as(A, (tx) => tx.update(flowFiles).set({ storageKey: "outra" })))).toMatch(/permission denied/);
  });

  it("limpeza leva só o que foi enviado há mais de um dia e não entrou em caso nenhum", async () => {
    const add = (key: string, instanceId: string | null) => as(A, (tx) => tx.insert(flowFiles).values({ tenantId: A.tenantId, instanceId, fileName: key, contentType: "x/y", sizeBytes: 1, storageKey: key, sha256: "0".repeat(64) }));
    await add("velho", null); await add("novo", null); await add("usado", A.instanceId);
    await owner`UPDATE flow_files SET created_at = now() - interval '2 days' WHERE storage_key IN ('velho', 'usado')`;
    expect(await withContext(db, {}, (tx) => tx.execute(sql`SELECT * FROM flow_files_purge(10)`))).toEqual([{ storage_key: "velho" }]);
  });
});

describe("formulários e cadastros (migração 0026)", () => {
  const record = (v: Partial<typeof formRecords.$inferInsert>) => ({ tenantId: A.tenantId, formId: A.formId, versionId: A.formVersionId, number: 2, title: "x", data: {}, ...v });
  const add = (v: Partial<typeof formRecords.$inferInsert>) => pgError(as(A, (tx) => tx.insert(formRecords).values(record(v))));

  it("registro, processo, caso e arquivo não apontam para outra organização", async () => {
    expect(await add({ formId: B.formId })).toMatch(/foreign key/);
    expect(await add({ versionId: B.formVersionId })).toMatch(/foreign key/);
    expect(await add({ createdBy: B.identityId })).toMatch(/foreign key/);
    expect(await add({ instanceId: B.instanceId })).toMatch(/foreign key/);
    expect(await add({ tenantId: B.tenantId })).toMatch(/row-level security/);
    expect(await pgError(as(A, (tx) => tx.insert(formRecordEvents).values({ tenantId: A.tenantId, recordId: B.recordId, event: "updated" })))).toMatch(/foreign key/);
    expect(await pgError(as(A, (tx) => tx.insert(flows).values({ tenantId: A.tenantId, name: "x", draftXml: "x", formId: B.formId })))).toMatch(/foreign key/);
    expect(await pgError(as(A, (tx) => tx.update(flowInstances).set({ recordId: B.recordId }).where(eq(flowInstances.id, A.instanceId))))).toMatch(/foreign key/);
    expect(await pgError(as(A, (tx) => tx.insert(flowFiles).values({ tenantId: A.tenantId, recordId: B.recordId, fileName: "a", contentType: "x/y", sizeBytes: 1, storageKey: "k", sha256: "0".repeat(64) })))).toMatch(/foreign key/);
  });

  it("versão e histórico não mudam, registro não é apagado e o valor único só vale entre os ativos", async () => {
    expect(await pgError(as(A, (tx) => tx.update(formVersions).set({ version: 9 })))).toMatch(/permission denied/);
    expect(await pgError(as(A, (tx) => tx.update(formRecordEvents).set({ event: "archived" })))).toMatch(/permission denied/);
    expect(await pgError(as(A, (tx) => tx.delete(formRecords)))).toMatch(/permission denied/);
    expect(await add({ uniqueValue: "1" })).toMatch(/form_records_unique/);
    expect(await add({ uniqueValue: "1", status: "archived" })).toBe("");
    expect(await add({ number: 2 })).toMatch(/duplicate key/);
  });

  it("arquivo guardado num registro não é apagado pela limpeza", async () => {
    await as(A, (tx) => tx.insert(flowFiles).values({ tenantId: A.tenantId, recordId: A.recordId, fileName: "a", contentType: "x/y", sizeBytes: 1, storageKey: "do-registro", sha256: "0".repeat(64) }));
    await owner`UPDATE flow_files SET created_at = now() - interval '3 days' WHERE storage_key = 'do-registro'`;
    const gone = await owner`SELECT storage_key FROM flow_files_purge(1000)`;
    expect(gone.map((g) => g.storage_key)).not.toContain("do-registro");
  });
});

describe("pedidos de fora: portal e link (migração 0027)", () => {
  const link = (key: string) => withContext(db, {}, (tx) => tx.execute(sql`SELECT * FROM flow_link_resolve(${key})`));
  const track = (hash: string) => withContext(db, {}, (tx) => tx.execute(sql`SELECT * FROM flow_track_resolve(${hash})`));
  const start = (s: S, v: Partial<typeof flowInstances.$inferInsert>) => as(s, (tx) => tx.insert(flowInstances)
    .values({ tenantId: s.tenantId, flowId: s.flowId, versionId: s.versionId, triggerType: "form.submitted", state: {}, ...v }));

  it("acesso e arquivo não apontam para processo de outra organização", async () => {
    expect(await pgError(as(A, (tx) => tx.insert(flowAccess).values({ tenantId: A.tenantId, flowId: B.flowId, linkKey: "x".repeat(22) })))).toMatch(/foreign key|duplicate key/);
    expect(await pgError(as(A, (tx) => tx.update(flowAccess).set({ updatedBy: B.identityId })))).toMatch(/foreign key/);
    expect(await as(A, (tx) => tx.update(flowAccess).set({ link: false }).where(eq(flowAccess.flowId, B.flowId)).returning())).toEqual([]);
    expect(await pgError(as(A, (tx) => tx.insert(flowFiles).values({ tenantId: A.tenantId, flowId: B.flowId, fileName: "a", contentType: "x/y", sizeBytes: 1, storageKey: "k", sha256: "0".repeat(64) })))).toMatch(/foreign key/);
  });

  it("nada aparece a mais por padrão, e mapa, pessoa ou resposta não ficam sem as etapas (migração 0029)", async () => {
    const [row] = await as(A, (tx) => tx.select().from(flowAccess).where(eq(flowAccess.flowId, A.flowId)));
    expect(row).toMatchObject({ showSteps: false, showMap: false, showPeople: false, showAnswers: false });
    for (const v of [{ showMap: true }, { showPeople: true }, { showAnswers: true }]) expect(await pgError(as(A, (tx) => tx.update(flowAccess).set(v)))).toMatch(/flow_access_show/);
    expect(await as(B, (tx) => tx.update(flowAccess).set({ showSteps: true, showMap: true }).where(eq(flowAccess.flowId, A.flowId)).returning())).toEqual([]);
  });

  it("o endereço público só leva ao próprio processo, e só com o link ligado e a organização ativa", async () => {
    const key = `link-${A.tenantId}`;
    expect(await link(key)).toMatchObject([{ tenant_id: A.tenantId, flow_id: A.flowId }]);
    expect(await link("nada")).toEqual([]);
    await as(A, (tx) => tx.update(flowAccess).set({ link: false }));
    expect(await link(key)).toEqual([]);
    await as(A, (tx) => tx.update(flowAccess).set({ link: true }));
    await owner`UPDATE tenants SET status = 'suspended', suspended_at = now() WHERE id = ${A.tenantId}`;
    expect(await link(key)).toEqual([]);
    await owner`UPDATE tenants SET status = 'active', suspended_at = NULL WHERE id = ${A.tenantId}`;
  });

  it("acompanhamento: só casos do link, um endereço por caso, até 90 dias depois do fim", async () => {
    const hash = `track-${randomUUID()}`;
    await start(A, { origin: "link", trackHash: hash, requesterName: "Rui" });
    expect(await track(hash)).toMatchObject([{ tenant_id: A.tenantId }]);
    expect(await pgError(start(B, { origin: "link", trackHash: hash }))).toMatch(/duplicate key/);
    expect(await pgError(start(A, { origin: "portal", trackHash: "outro" }))).toMatch(/check constraint/);
    expect(await pgError(start(A, { origin: "x" as "link" }))).toMatch(/check constraint/);
    await owner`UPDATE flow_instances SET status = 'completed', finished_at = now() - interval '89 days' WHERE track_hash = ${hash}`;
    expect(await track(hash)).toHaveLength(1);
    await owner`UPDATE flow_instances SET finished_at = now() - interval '91 days' WHERE track_hash = ${hash}`;
    expect(await track(hash)).toEqual([]);
  });
});

describe("subprocessos (migração 0028)", () => {
  it("caso aberto por uma etapa: só da própria organização", async () => {
    const [job] = await as(A, (tx) => tx.insert(flowJobs).values({ tenantId: A.tenantId, instanceId: A.instanceId, tokenId: "call-1", nodeId: "C", kind: "call", status: "waiting" }).returning());
    const child = (s: S) => as(s, (tx) => tx.insert(flowInstances).values({ tenantId: s.tenantId, flowId: s.flowId, versionId: s.versionId, triggerType: "form.submitted", state: {}, parentJobId: job!.id }).returning());
    expect((await child(A))[0]).toMatchObject({ parentJobId: job!.id });
    expect(await pgError(child(B))).toMatch(/foreign key/);
    expect(await as(B, (tx) => tx.select().from(flowInstances).where(eq(flowInstances.parentJobId, job!.id)))).toEqual([]);
  });
});
