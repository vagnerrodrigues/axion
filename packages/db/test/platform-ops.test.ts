import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, identities, platformAnnouncements, platformAuditEvents, withContext } from "../src/index.js";
import { APP_URL, OWNER_URL } from "./env.js";

const { db, close } = createDb(APP_URL, { max: 2 });
const owner = createDb(OWNER_URL, { max: 1 });
afterAll(async () => { await close(); await owner.close(); });

let op: string;
let user: string;
beforeAll(async () => {
  const tag = randomUUID();
  const [a] = await db.insert(identities).values({ email: `op-${tag}@test.axion`, name: "Op" }).returning();
  const [b] = await db.insert(identities).values({ email: `us-${tag}@test.axion`, name: "Us" }).returning();
  op = a!.id; user = b!.id;
  await owner.db.execute(sql`INSERT INTO platform_admins (identity_id) VALUES (${op})`);
});

describe("Auditoria e avisos da plataforma (migração 0010)", () => {
  it("só operador grava e lê a auditoria da plataforma; ninguém altera nem apaga", async () => {
    await expect(withContext(db, { identityId: user }, (tx) => tx.insert(platformAuditEvents).values({ actorId: user, action: "x" }))).rejects.toThrow();
    // operador não grava em nome de outra pessoa
    await expect(withContext(db, { identityId: op }, (tx) => tx.insert(platformAuditEvents).values({ actorId: user, action: "x" }))).rejects.toThrow();
    const [e] = await withContext(db, { identityId: op }, (tx) => tx.insert(platformAuditEvents).values({ actorId: op, action: "test.ok" }).returning());
    expect(await withContext(db, { identityId: user }, (tx) => tx.select().from(platformAuditEvents))).toEqual([]);
    await expect(owner.db.execute(sql`UPDATE platform_audit_events SET action = 'y' WHERE id = ${e!.id}`)).rejects.toThrow();
    await expect(owner.db.execute(sql`DELETE FROM platform_audit_events WHERE id = ${e!.id}`)).rejects.toThrow();
  });

  it("avisos: todos leem; só operador cria e encerra; texto em pt-BR obrigatório", async () => {
    await expect(withContext(db, { identityId: user }, (tx) => tx.insert(platformAnnouncements).values({ kind: "info", message: { "pt-BR": "x" }, createdBy: user }))).rejects.toThrow();
    await expect(withContext(db, { identityId: op }, (tx) => tx.insert(platformAnnouncements).values({ kind: "info", message: { en: "x" }, createdBy: op }))).rejects.toThrow();
    const [a] = await withContext(db, { identityId: op }, (tx) => tx.insert(platformAnnouncements).values({ kind: "info", message: { "pt-BR": "Olá" }, createdBy: op }).returning());
    const seen = await withContext(db, {}, (tx) => tx.select().from(platformAnnouncements));
    expect(seen.map((x) => x.id)).toContain(a!.id);
    const upd = await withContext(db, { identityId: user }, (tx) => tx.update(platformAnnouncements).set({ endedAt: new Date() }).where(sql`id = ${a!.id}`).returning());
    expect(upd).toEqual([]);
    await expect(withContext(db, { identityId: op }, (tx) => tx.update(platformAnnouncements).set({ kind: "warning" }).where(sql`id = ${a!.id}`))).rejects.toThrow();
    await withContext(db, { identityId: op }, (tx) => tx.update(platformAnnouncements).set({ endedAt: new Date() }).where(sql`id = ${a!.id}`));
  });

  it("funções de auditoria global e saúde recusam quem não é operador", async () => {
    await expect(withContext(db, { identityId: user }, (tx) => tx.execute(sql`SELECT * FROM platform_audit(true, 10)`))).rejects.toThrow();
    await expect(withContext(db, { identityId: user }, (tx) => tx.execute(sql`SELECT platform_health()`))).rejects.toThrow();
    const [h] = await withContext(db, { identityId: op }, (tx) => tx.execute(sql`SELECT platform_health() AS h`)) as unknown as { h: { migrations: number } }[];
    expect(h!.h.migrations).toBeGreaterThanOrEqual(10);
  });
});
