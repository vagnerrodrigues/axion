import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { aiContext, aiContextVersions, aiTeachMessages, aiConversations, aiFeedback, clientContacts, clientOrgs, aiGuidance, aiMessages, createDb, identities, memberships, tenants, withContext } from "../src/index.js";
import { APP_URL, OWNER_URL } from "./env.js";

const { db, close } = createDb(APP_URL, { max: 2 });
const owner = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
afterAll(async () => { await close(); await owner.end(); });

async function pgError(p: Promise<unknown>) {
  try { await p; } catch (e) { const err = e as { cause?: { message?: string }; message?: string }; return err.cause?.message ?? err.message ?? ""; }
  return "";
}

const T1 = randomUUID(), T2 = randomUUID();
let ana: string, caio: string, conversation: string, message: string, feedback: string;
beforeAll(async () => {
  const person = async (label: string) => (await db.insert(identities).values({ email: `${label}-${randomUUID()}@test.axion`, name: label }).returning())[0]!.id;
  [ana, caio] = [await person("ana"), await person("caio")];
  for (const [tenantId, identityId] of [[T1, ana], [T2, caio]] as const)
    await withContext(db, { tenantId }, async (tx) => {
      await tx.insert(tenants).values({ id: tenantId, name: "T", slug: `tr-${tenantId}` });
      await tx.insert(memberships).values({ tenantId, identityId, role: "admin" });
    });
  await withContext(db, { tenantId: T1, identityId: ana }, async (tx) => {
    const [c] = await tx.insert(aiConversations).values({ tenantId: T1, identityId: ana, title: "Conversa" }).returning();
    conversation = c!.id;
    const [m] = await tx.insert(aiMessages).values({ tenantId: T1, identityId: ana, conversationId: conversation, role: "assistant", content: "resposta" }).returning();
    message = m!.id;
    const [f] = await tx.insert(aiFeedback).values({ tenantId: T1, identityId: ana, messageId: message, audience: "staff", helped: false, question: "pergunta", answer: "resposta" }).returning();
    feedback = f!.id;
    await tx.insert(aiGuidance).values({ tenantId: T1, title: "NF-e", content: "Peça o código", audience: "all", feedbackId: feedback, createdBy: ana });
  });
});

describe("Treino da IA: isolamento entre organizações", () => {
  it("outra organização não lê, não altera e não apaga", async () => {
    await withContext(db, { tenantId: T2, identityId: caio }, async (tx) => {
      expect(await tx.select().from(aiFeedback)).toEqual([]);
      expect(await tx.select().from(aiGuidance)).toEqual([]);
      expect(await tx.update(aiFeedback).set({ helped: true }).returning()).toEqual([]);
      expect(await tx.delete(aiGuidance).returning()).toEqual([]);
    });
  });

  it("não grava na outra organização nem aponta para registro dela", async () => {
    const inT2 = <T>(fn: Parameters<typeof withContext<T>>[2]) => withContext(db, { tenantId: T2, identityId: caio }, fn);
    expect(await pgError(inT2((tx) => tx.insert(aiGuidance).values({ tenantId: T1, title: "x", content: "y", audience: "all" })))).toContain("row-level security");
    expect(await pgError(inT2((tx) => tx.insert(aiGuidance).values({ tenantId: T2, title: "x", content: "y", audience: "all", feedbackId: feedback })))).toContain("foreign key");
    expect(await pgError(inT2((tx) => tx.insert(aiFeedback).values({ tenantId: T2, identityId: caio, messageId: message, audience: "staff", helped: true, question: "q", answer: "a" })))).toContain("foreign key");
  });

  it("a avaliação não é apagada pela aplicação e sobrevive à conversa", async () => {
    expect(await pgError(withContext(db, { tenantId: T1, identityId: ana }, (tx) => tx.delete(aiFeedback)))).toContain("permission denied");
    await withContext(db, { tenantId: T1, identityId: ana }, (tx) => tx.delete(aiConversations).where(eq(aiConversations.id, conversation)));
    const [kept] = await withContext(db, { tenantId: T1 }, (tx) => tx.select().from(aiFeedback));
    expect(kept).toMatchObject({ id: feedback, messageId: null, answer: "resposta" });
  });
});

describe("Contexto da IA e conversa de treinamento", () => {
  it("o contexto de uma organização não é lido, gravado nem alterado por outra", async () => {
    await withContext(db, { tenantId: T1, identityId: ana }, (tx) => tx.insert(aiContext).values({ tenantId: T1, erp: "SAP B1" }));
    await withContext(db, { tenantId: T2, identityId: caio }, async (tx) => {
      expect(await tx.select().from(aiContext)).toEqual([]);
      expect(await tx.update(aiContext).set({ erp: "x" }).returning()).toEqual([]);
    });
    expect(await pgError(withContext(db, { tenantId: T2, identityId: caio }, (tx) => tx.insert(aiContext).values({ tenantId: T1 })))).toContain("row-level security");
  });

  it("a conversa de treinamento não aponta para pessoa de outra organização", async () => {
    const contact = await withContext(db, { tenantId: T1, identityId: ana }, async (tx) => {
      const [org] = await tx.insert(clientOrgs).values({ tenantId: T1, name: "Acme" }).returning();
      const [c] = await tx.insert(clientContacts).values({ tenantId: T1, clientOrgId: org!.id, name: "Cliente" }).returning();
      return c!.id;
    });
    expect(await pgError(withContext(db, { tenantId: T2, identityId: caio }, (tx) => tx.insert(aiConversations).values({ tenantId: T2, identityId: caio, title: "t", trainingContactId: contact })))).toContain("foreign key");
  });

  it("o chat de ensino e as versões do contexto são de uma organização só, e versão não se altera", async () => {
    await withContext(db, { tenantId: T1, identityId: ana }, async (tx) => {
      await tx.insert(aiContextVersions).values({ tenantId: T1, data: { erp: "SAP" } });
      await tx.insert(aiTeachMessages).values({ tenantId: T1, role: "user", content: "segredo" });
    });
    await withContext(db, { tenantId: T2, identityId: caio }, async (tx) => {
      expect(await tx.select().from(aiContextVersions)).toEqual([]);
      expect(await tx.select().from(aiTeachMessages)).toEqual([]);
      expect(await tx.update(aiTeachMessages).set({ content: "x" }).returning()).toEqual([]);
    });
    expect(await pgError(withContext(db, { tenantId: T2, identityId: caio }, (tx) => tx.insert(aiTeachMessages).values({ tenantId: T1, role: "user", content: "x" })))).toContain("row-level security");
    expect(await pgError(withContext(db, { tenantId: T1, identityId: ana }, (tx) => tx.delete(aiContextVersions)))).toContain("permission denied");
  });
});
