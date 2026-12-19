import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  auditEvents, businessCalendars, calendarHolidays, clientContacts, clientOrgs, contracts, createDb,
  identities, kbArticles, kbChunks, memberships, serviceCategories, slaPolicies, slaTargets, teamMembers,
  teams, tenants, ticketAttachments, ticketCounters, ticketMessages, tickets, timeEntries, withContext,
} from "../src/index.js";
import { APP_URL, OWNER_URL } from "./env.js";

const { db, close } = createDb(APP_URL, { max: 4 });
const owner = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
afterAll(async () => {
  await close();
  await owner.end();
});

interface Seeded {
  tenantId: string;
  identityId: string;
  clientId: string;
  contactId: string;
  teamId: string;
  contractId: string;
  ticketId: string;
}

const week = { mon: [["08:00", "18:00"]], tue: [["08:00", "18:00"]], wed: [["08:00", "18:00"]],
  thu: [["08:00", "18:00"]], fri: [["08:00", "18:00"]], sat: [], sun: [] } as const;

async function seed(label: string): Promise<Seeded> {
  const tenantId = randomUUID();
  const [identity] = await db.insert(identities)
    .values({ email: `${label}-${tenantId}@test.axion`, name: label }).returning();
  const identityId = identity!.id;
  return withContext(db, { tenantId }, async (tx) => {
    await tx.insert(tenants).values({ id: tenantId, name: `Tenant ${label}`, slug: `d-${tenantId}` });
    await tx.insert(memberships).values({ tenantId, identityId, role: "admin" });
    const [client] = await tx.insert(clientOrgs).values({ tenantId, name: `Cliente ${label}`, taxId: `tax-${tenantId}` }).returning();
    const [contact] = await tx.insert(clientContacts)
      .values({ tenantId, clientOrgId: client!.id, name: "Contato", email: `c-${tenantId}@cli.com` }).returning();
    const [team] = await tx.insert(teams).values({ tenantId, name: "N1" }).returning();
    await tx.insert(teamMembers).values({ tenantId, teamId: team!.id, identityId, isLead: true });
    const [cal] = await tx.insert(businessCalendars)
      .values({ tenantId, name: "Comercial", hours: week as never }).returning();
    await tx.insert(calendarHolidays).values({ tenantId, calendarId: cal!.id, day: "2026-12-25", name: "Natal" });
    const [policy] = await tx.insert(slaPolicies)
      .values({ tenantId, name: "Padrão", calendarId: cal!.id, isDefault: true }).returning();
    await tx.insert(slaTargets).values({ tenantId, slaPolicyId: policy!.id, priority: "high", firstResponseMinutes: 60, resolutionMinutes: 480 });
    const [contract] = await tx.insert(contracts).values({
      tenantId, clientOrgId: client!.id, code: "CT-1", name: "Banco de horas", type: "hours_bank",
      status: "active", startsOn: "2026-01-01", slaPolicyId: policy!.id, hoursIncluded: "20", hourlyRate: "180.00",
    }).returning();
    const [cat] = await tx.insert(serviceCategories).values({ tenantId, name: "Financeiro", defaultTeamId: team!.id }).returning();
    const [ticket] = await tx.insert(tickets).values({
      tenantId, subject: "Erro ao gerar boleto", description: "Mensagem de erro no SAP B1",
      clientOrgId: client!.id, contactId: contact!.id, assigneeId: identityId, teamId: team!.id,
      categoryId: cat!.id, contractId: contract!.id, slaPolicyId: policy!.id, priority: "high",
    }).returning();
    const [msg] = await tx.insert(ticketMessages)
      .values({ tenantId, ticketId: ticket!.id, authorType: "contact", authorId: contact!.id, body: "Print anexo" }).returning();
    await tx.insert(ticketAttachments).values({
      tenantId, ticketId: ticket!.id, messageId: msg!.id, fileName: "print.png", contentType: "image/png",
      sizeBytes: 1024, storageKey: `${tenantId}/print.png`, uploadedByType: "contact",
    });
    await tx.insert(timeEntries).values({
      tenantId, identityId, ticketId: ticket!.id, clientOrgId: client!.id, contractId: contract!.id,
      workDate: "2026-12-18", minutes: 45, billRate: "180.00",
    });
    const [art] = await tx.insert(kbArticles)
      .values({ tenantId, title: "Boleto no B1", body: "Passo a passo", status: "published", categoryId: cat!.id }).returning();
    await tx.insert(kbChunks).values({
      tenantId, articleId: art!.id, chunkIndex: 0, content: "Passo a passo",
      embedding: Array.from({ length: 1024 }, (_, i) => (i === 0 ? 1 : 0)), embeddingModel: "test",
    });
    return { tenantId, identityId, clientId: client!.id, contactId: contact!.id, teamId: team!.id, contractId: contract!.id, ticketId: ticket!.id };
  });
}

async function pgError(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const err = e as { cause?: { message?: string }; message: string };
    return err.cause?.message ?? err.message;
  }
  return "no error";
}

let A: Seeded;
let B: Seeded;

beforeAll(async () => {
  A = await seed("alice");
  B = await seed("bob");
});

describe("Desk: isolamento entre tenants", () => {
  const tables = {
    clientContacts, teams, teamMembers, businessCalendars, calendarHolidays, slaPolicies, slaTargets,
    contracts, serviceCategories, ticketCounters, tickets, ticketMessages, ticketAttachments, timeEntries,
    kbArticles, kbChunks,
  } as const;

  for (const [name, table] of Object.entries(tables)) {
    it(`${name}: tenant A só enxerga as próprias linhas`, async () => {
      const rows = await withContext(db, { tenantId: A.tenantId }, (tx) => tx.select().from(table));
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((r) => r.tenantId === A.tenantId)).toBe(true);
    });

    it(`${name}: sem tenant no contexto não devolve nada`, async () => {
      const rows = await withContext(db, {}, (tx) => tx.select().from(table));
      expect(rows).toEqual([]);
    });
  }

  it("FK composta: chamado do tenant A não aponta para cliente do tenant B", async () => {
    const msg = await pgError(withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.insert(tickets).values({ tenantId: A.tenantId, subject: "x", clientOrgId: B.clientId })));
    expect(msg).toMatch(/foreign key/);
  });

  it("FK composta: só membro do tenant pode ser responsável", async () => {
    const msg = await pgError(withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.insert(tickets).values({ tenantId: A.tenantId, subject: "x", assigneeId: B.identityId })));
    expect(msg).toMatch(/foreign key/);
  });

  it("FK composta: apontamento não usa contrato de outro tenant", async () => {
    const msg = await pgError(withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.insert(timeEntries).values({ tenantId: A.tenantId, identityId: A.identityId, contractId: B.contractId, workDate: "2026-12-18", minutes: 10 })));
    expect(msg).toMatch(/foreign key/);
  });

  it("não altera chamado de outro tenant", async () => {
    const rows = await withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.update(tickets).set({ subject: "hack" }).where(eq(tickets.id, B.ticketId)).returning());
    expect(rows).toEqual([]);
  });
});

describe("Desk: regras do chamado", () => {
  it("número é sequencial por tenant e começa em 1 em cada um", async () => {
    const [a] = await withContext(db, { tenantId: A.tenantId }, (tx) => tx.select().from(tickets));
    const [b] = await withContext(db, { tenantId: B.tenantId }, (tx) => tx.select().from(tickets));
    expect(a!.number).toBe(1);
    expect(b!.number).toBe(1);
  });

  it("inserções concorrentes não repetem número", async () => {
    const n = 20;
    await Promise.all(Array.from({ length: n }, (_, i) => withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.insert(tickets).values({ tenantId: A.tenantId, subject: `concorrente ${i}` }))));
    const rows = await withContext(db, { tenantId: A.tenantId }, (tx) => tx.select({ n: tickets.number }).from(tickets));
    const numbers = rows.map((r) => r.n).sort((x, y) => x - y);
    expect(numbers).toEqual(Array.from({ length: n + 1 }, (_, i) => i + 1));
  });

  it("update incrementa version e updated_at", async () => {
    const [before] = await withContext(db, { tenantId: A.tenantId }, (tx) => tx.select().from(tickets).where(eq(tickets.id, A.ticketId)));
    const [after] = await withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.update(tickets).set({ status: "open" }).where(eq(tickets.id, A.ticketId)).returning());
    expect(after!.version).toBe(before!.version + 1);
    expect(after!.updatedAt.getTime()).toBeGreaterThanOrEqual(before!.updatedAt.getTime());
  });

  it("busca textual encontra pelo assunto", async () => {
    const rows = await withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.select({ id: tickets.id }).from(tickets).where(sql`search @@ plainto_tsquery('simple', 'boleto')`));
    expect(rows.map((r) => r.id)).toEqual([A.ticketId]);
  });

  it("busca semântica (pgvector) respeita o tenant", async () => {
    const q = `[${Array.from({ length: 1024 }, (_, i) => (i === 0 ? 1 : 0)).join(",")}]`;
    const rows = await withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.select({ t: kbChunks.tenantId }).from(kbChunks).orderBy(sql`embedding <=> ${q}::vector`).limit(5));
    expect(rows.length).toBe(1);
    expect(rows[0]!.t).toBe(A.tenantId);
  });

  it("chaves uuid_v7 saem em ordem de criação", async () => {
    const rows = await withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.select({ id: tickets.id, number: tickets.number }).from(tickets).orderBy(tickets.id));
    const firstTwo = rows.slice(0, 2).map((r) => r.number);
    expect(firstTwo[0]).toBe(1);
    expect(rows.every((r) => r.id[14] === "7")).toBe(true);
  });
});

describe("Auditoria particionada", () => {
  it("evento cai na partição do mês e continua append-only", async () => {
    await withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.insert(auditEvents).values({ tenantId: A.tenantId, actorType: "agent", action: "ticket.triaged", targetType: "ticket", targetId: A.ticketId }));
    const [row] = await owner<{ part: string }[]>`
      SELECT tableoid::regclass::text AS part FROM audit_events WHERE target_id = ${A.ticketId} LIMIT 1`;
    const now = new Date();
    const expected = `audit_events_y${now.getUTCFullYear()}m${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
    expect(row!.part).toBe(expected);
    const upd = await pgError(withContext(db, { tenantId: A.tenantId }, (tx) =>
      tx.update(auditEvents).set({ action: "x" }).where(eq(auditEvents.tenantId, A.tenantId))));
    expect(upd).toMatch(/permission denied|append-only/);
  });

  it("há partições criadas para os próximos 12 meses", async () => {
    const [r] = await owner<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_inherits WHERE inhparent = 'audit_events'::regclass`;
    expect(r!.n).toBeGreaterThanOrEqual(13);
  });

  it("app não lê partição diretamente (sem grant)", async () => {
    const part = (await owner<{ p: string }[]>`
      SELECT c.relname AS p FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
      WHERE i.inhparent = 'audit_events'::regclass LIMIT 1`)[0]!.p;
    const msg = await pgError(withContext(db, { tenantId: A.tenantId }, (tx) => tx.execute(sql.raw(`SELECT * FROM ${part}`))));
    expect(msg).toMatch(/permission denied/);
  });
});
