import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, identities, invitations, memberships, tenants, withContext } from "../src/index.js";
import { APP_URL } from "./env.js";

const { db, close } = createDb(APP_URL, { max: 2 });
afterAll(async () => { await close(); });
const hash = (t: string) => createHash("sha256").update(t).digest("hex");

async function seed(label: string) {
  const tenantId = randomUUID();
  const [identity] = await db.insert(identities).values({ email: `${label}-${tenantId}@test.axion`, name: label }).returning();
  const token = randomUUID();
  await withContext(db, { tenantId }, async (tx) => {
    await tx.insert(tenants).values({ id: tenantId, name: `Tenant ${label}`, slug: `tm-${tenantId}` });
    await tx.insert(memberships).values({ tenantId, identityId: identity!.id, role: "admin" });
    await tx.insert(invitations).values({
      tenantId, email: `convidado-${tenantId}@test.axion`, role: "technician", tokenHash: hash(token),
      invitedBy: identity!.id, expiresAt: new Date(Date.now() + 86400_000),
    });
  });
  return { tenantId, identityId: identity!.id, token };
}

let A: Awaited<ReturnType<typeof seed>>;
let B: Awaited<ReturnType<typeof seed>>;
beforeAll(async () => { A = await seed("tm-a"); B = await seed("tm-b"); });

describe("Convites", () => {
  it("tenant A só enxerga os próprios convites", async () => {
    const rows = await withContext(db, { tenantId: A.tenantId }, (tx) => tx.select().from(invitations));
    expect(rows.length).toBe(1);
    expect(rows.every((r) => r.tenantId === A.tenantId)).toBe(true);
  });

  it("sem tenant no contexto não devolve nada", async () => {
    expect(await withContext(db, {}, (tx) => tx.select().from(invitations))).toEqual([]);
  });

  it("busca por token devolve só aquele convite, sem tenant no contexto", async () => {
    const rows = await withContext(db, {}, (tx) => tx.execute(sql`SELECT * FROM invitation_by_token(${hash(B.token)})`)) as unknown as { tenant_id: string; role: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ tenant_id: B.tenantId, role: "technician" });
    const none = await withContext(db, {}, (tx) => tx.execute(sql`SELECT * FROM invitation_by_token(${hash("errado")})`)) as unknown as unknown[];
    expect(none).toHaveLength(0);
  });

  it("um convite em aberto por e-mail", async () => {
    const dup = withContext(db, { tenantId: A.tenantId }, (tx) => tx.insert(invitations).values({
      tenantId: A.tenantId, email: `convidado-${A.tenantId}@test.axion`, role: "manager", tokenHash: hash(randomUUID()), expiresAt: new Date(),
    }));
    await expect(dup).rejects.toThrow();
  });

  it("convite não aponta para quem convidou em outro tenant", async () => {
    const bad = withContext(db, { tenantId: A.tenantId }, (tx) => tx.insert(invitations).values({
      tenantId: A.tenantId, email: `x-${randomUUID()}@t.io`, role: "manager", tokenHash: hash(randomUUID()), invitedBy: B.identityId, expiresAt: new Date(),
    }));
    await expect(bad).rejects.toThrow();
  });
});

describe("MFA (0005)", () => {
  it("segredo ativo só existe com MFA ligado", async () => {
    await expect(db.update(identities).set({ mfaSecret: "v1.x.y.z" }).where(sql`${identities.id} = ${A.identityId}`)).rejects.toThrow();
    await db.update(identities).set({ mfaSecret: "v1.x.y.z", mfaEnabledAt: new Date() }).where(sql`${identities.id} = ${A.identityId}`);
    await db.update(identities).set({ mfaSecret: null, mfaEnabledAt: null }).where(sql`${identities.id} = ${A.identityId}`);
  });
});

describe("Funções da plataforma (0006)", () => {
  it("recusam quem não é operador, mesmo chamadas direto pelo papel da app", async () => {
    await expect(withContext(db, { identityId: A.identityId }, (tx) => tx.execute(sql`SELECT * FROM platform_tenants()`))).rejects.toThrow();
    await expect(withContext(db, { identityId: A.identityId }, (tx) => tx.execute(sql`SELECT platform_set_tenant_status(${B.tenantId}, 'suspended')`))).rejects.toThrow();
    await expect(db.execute(sql`INSERT INTO platform_admins (identity_id) VALUES (${A.identityId})`)).rejects.toThrow();
  });
});

describe("Solicitações de organização (0007)", () => {
  it("cada pessoa só vê o próprio pedido e não cria pedido já aprovado", async () => {
    const { tenantRequests } = await import("../src/index.js");
    await withContext(db, { identityId: A.identityId }, (tx) => tx.insert(tenantRequests).values({ identityId: A.identityId, organizationName: "Pedido A" }));
    expect(await withContext(db, { identityId: B.identityId }, (tx) => tx.select().from(tenantRequests))).toEqual([]);
    expect((await withContext(db, { identityId: A.identityId }, (tx) => tx.select().from(tenantRequests))).length).toBe(1);
    await expect(withContext(db, { identityId: B.identityId }, (tx) =>
      tx.insert(tenantRequests).values({ identityId: B.identityId, organizationName: "Burla", status: "approved", decidedAt: new Date() }))).rejects.toThrow();
    await expect(withContext(db, { identityId: A.identityId }, (tx) => tx.execute(sql`SELECT * FROM platform_tenant_requests(NULL)`))).rejects.toThrow();
  });
});
