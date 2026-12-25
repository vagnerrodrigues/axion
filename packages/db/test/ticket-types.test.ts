import { randomUUID } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, tenants, tickets, ticketTypes, withContext } from "../src/index.js";
import { APP_URL } from "./env.js";

/** 0041 e 0043: tipos de chamado cadastráveis, com os padrões criados junto da organização e isolados por tenant. */
const { db, close } = createDb(APP_URL, { max: 2 });
afterAll(() => close());

async function org(locale: string) {
  const tenantId = randomUUID();
  await withContext(db, { tenantId }, (tx) => tx.insert(tenants).values({ id: tenantId, name: `T ${locale}`, slug: `tt-${tenantId}`, defaultLocale: locale }));
  return tenantId;
}
const types = (tenantId: string) => withContext(db, { tenantId }, (tx) => tx.select().from(ticketTypes).orderBy(asc(ticketTypes.sortOrder)));

describe("tipos de chamado (0041)", () => {
  let A: string, B: string;
  beforeAll(async () => { A = await org("pt-BR"); B = await org("en"); });

  it("organização nova nasce com um tipo para cada comportamento, no idioma dela; no portal, só os dois primeiros", async () => {
    expect((await types(A)).map((t) => [t.name, t.baseType, t.portal])).toEqual([["Problema", "incident", true], ["Requisição", "service_request", true],
      ["Dúvida", "question", false], ["Mudança", "change", false], ["Causa raiz", "problem", false]]);
    expect((await types(B)).map((t) => t.name)).toEqual(["Problem", "Request", "Question", "Change", "Root cause"]);
  });

  it("um tenant não lê, não muda e não usa o tipo do outro", async () => {
    const [mine] = await types(A);
    expect((await types(B)).some((t) => t.id === mine!.id)).toBe(false);
    const changed = await withContext(db, { tenantId: B }, (tx) => tx.update(ticketTypes).set({ name: "x" }).where(eq(ticketTypes.id, mine!.id)).returning());
    expect(changed).toEqual([]);
    await expect(withContext(db, { tenantId: B }, (tx) => tx.insert(ticketTypes).values({ tenantId: A, name: "Invasor", baseType: "incident" }))).rejects.toThrow();
    await expect(withContext(db, { tenantId: B }, (tx) => tx.insert(tickets).values({ tenantId: B, subject: "x", typeId: mine!.id }))).rejects.toThrow();
  });

  it("nome repetido, mesmo com outra caixa, é recusado; tipo não se apaga", async () => {
    await expect(withContext(db, { tenantId: A }, (tx) => tx.insert(ticketTypes).values({ tenantId: A, name: "PROBLEMA", baseType: "incident" }))).rejects.toThrow();
    await expect(withContext(db, { tenantId: A }, (tx) => tx.delete(ticketTypes))).rejects.toThrow();
  });
});
