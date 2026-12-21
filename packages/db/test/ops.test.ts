import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createDb, identities, memberships, opsSefazPeriods, opsSefazPolls, opsStatusPages, tenants, withContext } from "../src/index.js";
import { APP_URL } from "./env.js";

const { db, close } = createDb(APP_URL, { max: 2 });
afterAll(async () => { await close(); });

async function tenant(label: string) {
  const tenantId = randomUUID();
  const [identity] = await db.insert(identities).values({ email: `${label}-${tenantId}@test.axion`, name: label }).returning();
  await withContext(db, { tenantId, identityId: identity!.id }, async (tx) => {
    await tx.insert(tenants).values({ id: tenantId, name: `Org ${label}`, slug: `ops-${tenantId}` });
    await tx.insert(memberships).values({ tenantId, identityId: identity!.id, role: "admin" });
  });
  return { tenantId, identityId: identity!.id };
}

type Change = { authorizer: string; service: string; from: string | null; to: string };
const record = (at: Date, rows: { authorizer: string; service: string; status: string }[], ok = true) =>
  withContext(db, {}, async (tx) => {
    const r = (await tx.execute(sql`SELECT ops_sefaz_record(${at.toISOString()}::timestamptz, NULL, ${ok}, NULL, 10, '{}'::jsonb, ${JSON.stringify(rows)}::jsonb) AS c`)) as unknown as { c: Change[] }[];
    return r[0]!.c;
  });

describe("Observabilidade: SEFAZ e página de status (migração 0015)", () => {
  it("a aplicação só lê as tabelas globais; grava apenas pela função", async () => {
    await expect(withContext(db, {}, (tx) => tx.insert(opsSefazPolls).values({ ok: true }))).rejects.toThrow();
    await expect(withContext(db, {}, (tx) => tx.insert(opsSefazPeriods).values({
      authorizer: "XX", service: "authorization", status: "green", startedAt: new Date(), lastSeenAt: new Date(),
    }))).rejects.toThrow();
    await expect(withContext(db, {}, (tx) => tx.update(opsSefazPeriods).set({ status: "green" }))).rejects.toThrow();
    await expect(withContext(db, {}, (tx) => tx.delete(opsSefazPolls))).rejects.toThrow();
  });

  it("função registra transições, ignora repetição e fecha buraco de coleta sem inventar disponibilidade", async () => {
    const a = Array.from({ length: 8 }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26))).join("");
    const auth = (status: string) => [{ authorizer: a, service: "authorization", status }];
    const t0 = new Date(Date.now() - 3 * 3_600_000);
    const at = (min: number) => new Date(t0.getTime() + min * 60_000);
    expect(await record(at(0), auth("green"))).toEqual([{ authorizer: a, service: "authorization", from: null, to: "green" }]);
    expect(await record(at(5), auth("green"))).toEqual([]);
    expect(await record(at(10), auth("red"))).toEqual([{ authorizer: a, service: "authorization", from: "green", to: "red" }]);
    expect(await record(at(9), auth("green"))).toEqual([]); // fora de ordem: ignorada
    // 60 min sem coleta: o período vermelho fecha na última vez visto, e um novo começa
    expect(await record(at(70), auth("red"))).toEqual([]);
    await expect(record(at(75), auth("purple"))).rejects.toThrow();
    // falha de coleta não mexe nos períodos
    await record(at(80), [], false);
    const ps = await withContext(db, {}, (tx) => tx.select().from(opsSefazPeriods).where(eq(opsSefazPeriods.authorizer, a)).orderBy(opsSefazPeriods.startedAt));
    expect(ps.map((p) => [p.status, p.startedAt.getTime(), p.endedAt?.getTime() ?? null])).toEqual([
      ["green", at(0).getTime(), at(10).getTime()],
      ["red", at(10).getTime(), at(10).getTime()],
      ["red", at(70).getTime(), null],
    ]);
    // serviço que some da tabela do portal é encerrado
    await record(at(85), [{ authorizer: "ZZ", service: "authorization", status: "green" }]);
    const [open] = await withContext(db, {}, (tx) => tx.select().from(opsSefazPeriods).where(sql`authorizer = ${a} AND ended_at IS NULL`));
    expect(open).toBeUndefined();
  });

  it("página de status isolada por organização; leitura pública só quando ligada", async () => {
    const A = await tenant("opsA");
    const B = await tenant("opsB");
    const slug = `st-${A.tenantId.slice(0, 8)}`;
    await withContext(db, A, (tx) => tx.insert(opsStatusPages).values({ tenantId: A.tenantId, slug, enabled: false, ufs: ["SP"] }));
    // B não vê nem grava pela organização A
    expect(await withContext(db, B, (tx) => tx.select().from(opsStatusPages))).toEqual([]);
    await expect(withContext(db, B, (tx) => tx.insert(opsStatusPages).values({ tenantId: A.tenantId, slug: `x-${slug}`, ufs: [] }))).rejects.toThrow();
    const upd = await withContext(db, B, (tx) => tx.update(opsStatusPages).set({ enabled: true }).where(eq(opsStatusPages.tenantId, A.tenantId)).returning());
    expect(upd).toEqual([]);
    // valores inválidos
    await expect(withContext(db, B, (tx) => tx.insert(opsStatusPages).values({ tenantId: B.tenantId, slug: "Com Espaço", ufs: [] }))).rejects.toThrow();
    await expect(withContext(db, B, (tx) => tx.insert(opsStatusPages).values({ tenantId: B.tenantId, slug: `b-${slug}`, ufs: ["XX"] }))).rejects.toThrow();

    const pub = (s: string) => withContext(db, {}, (tx) => tx.execute(sql`SELECT * FROM ops_public_status_page(${s})`)) as unknown as Promise<unknown[]>;
    expect(await pub(slug)).toEqual([]);
    await withContext(db, A, (tx) => tx.update(opsStatusPages).set({ enabled: true }).where(eq(opsStatusPages.tenantId, A.tenantId)));
    expect(await pub(slug)).toEqual([{ title: "Org opsA", org_name: "Org opsA", ufs: ["SP"] }]);
    // sem contexto, a tabela em si continua fechada
    expect(await withContext(db, {}, (tx) => tx.select().from(opsStatusPages))).toEqual([]);
  });
});
