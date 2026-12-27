import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, notificationSettings, notificationTemplates, surveys, tenants, tickets, withContext } from "../src/index.js";
import { APP_URL, OWNER_URL } from "./env.js";

const { db, close } = createDb(APP_URL, { max: 2 });
const owner = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
const A = randomUUID(), B = randomUUID();
const hash = randomUUID();
let ticketA = "";
const row = (tenantId: string, extra: object = {}) => ({ tenantId, kind: "nps" as const, tokenHash: randomUUID(), expiresAt: new Date(Date.now() + 86_400_000), ...extra });

beforeAll(async () => {
  for (const id of [A, B]) await withContext(db, { tenantId: id }, (tx) => tx.insert(tenants).values({ id, name: "Tenant", slug: `srv-${id}` }));
  await withContext(db, { tenantId: A }, async (tx) => {
    ticketA = (await tx.insert(tickets).values({ tenantId: A, subject: "x" }).returning())[0]!.id;
    await tx.insert(surveys).values({ ...row(A), tokenHash: hash });
    await tx.insert(notificationTemplates).values({ tenantId: A, event: "mention", locale: "pt-BR", subject: "s", body: "b" });
    await tx.insert(notificationSettings).values({ tenantId: A });
  });
});
afterAll(async () => { await owner`DELETE FROM tenants WHERE id IN (${A}, ${B})`; await close(); await owner.end(); });

describe("templates e pesquisas (0057)", () => {
  it("isolados por organização", async () => {
    for (const table of [surveys, notificationTemplates, notificationSettings]) {
      expect(await withContext(db, { tenantId: A }, (tx) => tx.select().from(table))).toHaveLength(1);
      expect(await withContext(db, { tenantId: B }, (tx) => tx.select().from(table))).toEqual([]);
      expect(await withContext(db, {}, (tx) => tx.select().from(table))).toEqual([]);
    }
    expect(await withContext(db, { tenantId: B }, (tx) => tx.update(surveys).set({ comment: "x" }).where(eq(surveys.tenantId, A)).returning())).toEqual([]);
    await expect(withContext(db, { tenantId: B }, (tx) => tx.insert(surveys).values(row(A)))).rejects.toThrow();
  });

  it("pesquisa não referencia chamado de outra organização, não se repete por chamado e não é apagada pela aplicação", async () => {
    await expect(withContext(db, { tenantId: B }, (tx) => tx.insert(surveys).values(row(B, { kind: "csat", ticketId: ticketA })))).rejects.toThrow();
    await withContext(db, { tenantId: A }, (tx) => tx.insert(surveys).values(row(A, { kind: "csat", ticketId: ticketA })));
    await expect(withContext(db, { tenantId: A }, (tx) => tx.insert(surveys).values(row(A, { kind: "csat", ticketId: ticketA })))).rejects.toThrow();
    await expect(withContext(db, { tenantId: A }, (tx) => tx.delete(surveys))).rejects.toThrow();
  });

  it("nota fora da escala é recusada e o link só revela a organização dona", async () => {
    await expect(withContext(db, { tenantId: A }, (tx) => tx.update(surveys).set({ score: 11, answeredAt: new Date() }).where(eq(surveys.tokenHash, hash)))).rejects.toThrow();
    const app = postgres(APP_URL, { max: 1 });
    try {
      expect(await app`SELECT tenant_id FROM survey_by_token(${hash})`).toEqual([{ tenant_id: A }]);
      expect(await app`SELECT * FROM survey_by_token(${randomUUID()})`).toHaveLength(0);
    } finally { await app.end(); }
  });
});
