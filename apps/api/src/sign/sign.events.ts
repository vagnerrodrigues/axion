import { createHash } from "node:crypto";
import { and, asc, desc, eq } from "drizzle-orm";
import { signEvents, type Tx } from "@axion/db";

/** Trilha encadeada: mexer, apagar ou reordenar uma linha quebra o hash das seguintes. */

/** JSON com chaves em ordem: o jsonb do banco não preserva a ordem em que foram gravadas. */
const canonical = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
};

type Row = Pick<typeof signEvents.$inferSelect, "documentId" | "signerId" | "seq" | "type" | "ip" | "userAgent" | "data" | "prevHash" | "createdAt">;
const hashOf = (e: Row) => createHash("sha256")
  .update(canonical([e.prevHash, e.documentId, e.signerId, e.seq, e.type, e.ip, e.userAgent, e.data, e.createdAt.toISOString()])).digest("hex");

export interface NewEvent { signerId?: string | null; type: string; ip?: string | null; userAgent?: string | null; data?: Record<string, unknown> }

/** Quem chama precisa estar com o documento travado (FOR UPDATE), para a sequência não bifurcar. */
export async function addEvent(tx: Tx, tenantId: string, documentId: string, e: NewEvent) {
  const [last] = await tx.select({ seq: signEvents.seq, hash: signEvents.hash }).from(signEvents)
    .where(and(eq(signEvents.tenantId, tenantId), eq(signEvents.documentId, documentId))).orderBy(desc(signEvents.seq)).limit(1);
  const row = {
    documentId, signerId: e.signerId ?? null, seq: (last?.seq ?? 0) + 1, type: e.type, ip: e.ip ?? null, userAgent: e.userAgent?.slice(0, 400) ?? null,
    data: e.data ?? {}, prevHash: last?.hash ?? "", createdAt: new Date(),
  };
  const hash = hashOf(row);
  await tx.insert(signEvents).values({ tenantId, ...row, hash });
  return hash;
}

export async function trail(tx: Tx, tenantId: string, documentId: string) {
  const rows = await tx.select().from(signEvents).where(and(eq(signEvents.tenantId, tenantId), eq(signEvents.documentId, documentId))).orderBy(asc(signEvents.seq));
  const valid = rows.every((r, i) => r.seq === i + 1 && r.prevHash === (i ? rows[i - 1]!.hash : "") && r.hash === hashOf(r));
  return { rows, valid, head: rows.at(-1)?.hash ?? "" };
}
