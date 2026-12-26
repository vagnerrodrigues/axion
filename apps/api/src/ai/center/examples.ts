import { Injectable } from "@nestjs/common";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { aiExamples, aiExampleVersions, identities, serviceCategories, withContext, type Db, type Tx } from "@axion/db";
import { AuditService } from "../../audit/audit.service.js";
import { mapDbError, notFound } from "../../common/errors.js";
import type { TenantCtx } from "../../common/tenant.guard.js";
import { InjectDb } from "../../db/db.module.js";
import { searchTerms } from "../../kb/kb.js";
import { SKILL_KEYS } from "./skills.js";

const long = z.string().trim().max(2000);
const fields = {
  name: z.string().trim().min(3).max(120),
  context: long,
  question: long.min(3),
  expectedAnswer: long.min(3),
  procedure: long,
  avoidAnswer: long,
  notes: long,
  skill: z.enum(SKILL_KEYS as [string, ...string[]]).nullable(),
  categoryId: z.uuid().nullable(),
  audience: z.enum(["all", "staff", "portal"]),
  active: z.boolean(),
};
export const exampleSchema = z.object({
  ...fields, context: long.default(""), procedure: long.default(""), avoidAnswer: long.default(""), notes: long.default(""),
  skill: fields.skill.optional(), categoryId: fields.categoryId.optional(), audience: fields.audience.default("all"), active: fields.active.default(true),
});
export const examplePatchSchema = z.object(fields).partial();
export type ExampleInput = z.infer<typeof exampleSchema>;
export type ExamplePatch = z.infer<typeof examplePatchSchema>;

const KEYS = Object.keys(fields) as (keyof typeof fields)[];
const snapshot = (row: typeof aiExamples.$inferSelect) => Object.fromEntries(KEYS.map((k) => [k, row[k]]));

/** Teto do texto de exemplos em uma pergunta: no modelo próprio em CPU, texto demais vira espera. */
const BUDGET = 3000;
const MAX_PICKED = 3;

type Picked = Pick<typeof aiExamples.$inferSelect, "id" | "name" | "context" | "question" | "expectedAnswer" | "procedure" | "avoidAnswer">;

/**
 * Exemplos parecidos com a pergunta, por palavras em comum (nome, pergunta e contexto). Sem palavra em comum, nenhum:
 * exemplo sem relação só confunde o modelo. As anotações internas nunca vão.
 */
export async function relevantExamples(tx: Tx, question: string, audience: "staff" | "portal", ids?: string[]): Promise<Picked[]> {
  const rows = await tx.select({
    id: aiExamples.id, name: aiExamples.name, context: aiExamples.context, question: aiExamples.question,
    expectedAnswer: aiExamples.expectedAnswer, procedure: aiExamples.procedure, avoidAnswer: aiExamples.avoidAnswer,
  }).from(aiExamples)
    .where(and(eq(aiExamples.active, true), inArray(aiExamples.audience, ["all", audience]), ids ? inArray(aiExamples.id, ids.length ? ids : ["00000000-0000-0000-0000-000000000000"]) : undefined))
    .orderBy(desc(aiExamples.updatedAt)).limit(300);
  const terms = searchTerms(question);
  // Uma palavra só em comum basta apenas quando a pergunta é curta.
  const min = terms.length > 3 ? 2 : 1;
  const scored = rows.map((r) => {
    const text = `${r.name} ${r.question} ${r.context}`.toLowerCase();
    return { r, score: terms.filter((t) => text.includes(t)).length };
  }).filter((x) => x.score >= min).sort((a, b) => b.score - a.score);
  let used = 0;
  return scored.map((x) => x.r).filter((r) => {
    const size = exampleText(r).length;
    if (used + size > BUDGET) return false;
    used += size;
    return true;
  }).slice(0, MAX_PICKED);
}

const exampleText = (e: Picked) => [
  `### ${e.name}`, e.context && `Situação: ${e.context}`, `Pergunta: ${e.question}`, e.procedure && `Procedimento correto: ${e.procedure}`,
  `Resposta esperada: ${e.expectedAnswer}`, e.avoidAnswer && `Não responda assim: ${e.avoidAnswer}`,
].filter(Boolean).join("\n");

export function examplesBlock(items: Picked[]) {
  if (!items.length) return "";
  return `\n\n## Exemplos de atendimento aprovados pela organização\nSe a pergunta for parecida, siga o procedimento e o jeito de responder. Não copie nomes, números ou dados do exemplo.\n${items.map(exampleText).join("\n\n")}`;
}

/** Exemplos de atendimento: conversa esperada que a IA recebe quando a pergunta é parecida. */
@Injectable()
export class ExamplesService {
  constructor(@InjectDb() private readonly db: Db, private readonly audit: AuditService) {}

  private tx<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>) {
    return withContext(this.db, { tenantId: ctx.tenantId, identityId: ctx.identityId }, fn).catch(mapDbError);
  }
  private record(tx: Tx, ctx: TenantCtx, action: string, id: string, metadata?: Record<string, unknown>) {
    return this.audit.record(tx, { tenantId: ctx.tenantId, actorType: "user", actorId: ctx.identityId, action, targetType: "ai_example", targetId: id, metadata, ip: ctx.ip });
  }
  private version(tx: Tx, ctx: TenantCtx, row: typeof aiExamples.$inferSelect) {
    return tx.insert(aiExampleVersions).values({ tenantId: ctx.tenantId, exampleId: row.id, version: row.version, data: snapshot(row), createdBy: ctx.identityId });
  }

  list(ctx: TenantCtx) {
    return this.tx(ctx, async (tx) => ({
      items: await tx.select({
        id: aiExamples.id, name: aiExamples.name, context: aiExamples.context, question: aiExamples.question, expectedAnswer: aiExamples.expectedAnswer,
        procedure: aiExamples.procedure, avoidAnswer: aiExamples.avoidAnswer, notes: aiExamples.notes, skill: aiExamples.skill, categoryId: aiExamples.categoryId,
        categoryName: serviceCategories.name, audience: aiExamples.audience, active: aiExamples.active, version: aiExamples.version, updatedAt: aiExamples.updatedAt,
      }).from(aiExamples).leftJoin(serviceCategories, eq(serviceCategories.id, aiExamples.categoryId)).orderBy(desc(aiExamples.updatedAt)).limit(300),
    }));
  }

  versions(ctx: TenantCtx, id: string) {
    return this.tx(ctx, (tx) => tx.select({ version: aiExampleVersions.version, data: aiExampleVersions.data, createdAt: aiExampleVersions.createdAt, person: identities.name })
      .from(aiExampleVersions).leftJoin(identities, eq(identities.id, aiExampleVersions.createdBy))
      .where(eq(aiExampleVersions.exampleId, id)).orderBy(desc(aiExampleVersions.version)).limit(30));
  }

  create(ctx: TenantCtx, input: ExampleInput) {
    return this.tx(ctx, async (tx) => {
      const [row] = await tx.insert(aiExamples).values({ ...input, tenantId: ctx.tenantId, createdBy: ctx.identityId }).returning();
      await this.version(tx, ctx, row!);
      await this.record(tx, ctx, "ai.example_created", row!.id, { name: row!.name });
      return { id: row!.id };
    });
  }

  update(ctx: TenantCtx, id: string, patch: ExamplePatch) {
    return this.tx(ctx, (tx) => this.write(tx, ctx, id, patch, "ai.example_updated"));
  }

  private async write(tx: Tx, ctx: TenantCtx, id: string, patch: ExamplePatch, action: string, extra?: Record<string, unknown>) {
    const [current] = await tx.select().from(aiExamples).where(eq(aiExamples.id, id)).limit(1).for("update");
    if (!current) throw notFound("example");
    const [row] = await tx.update(aiExamples).set({ ...patch, version: sql`${aiExamples.version} + 1`, updatedAt: new Date() }).where(eq(aiExamples.id, id)).returning();
    await this.version(tx, ctx, row!);
    await this.record(tx, ctx, action, id, { name: row!.name, fields: Object.keys(patch), version: row!.version, ...extra });
  }

  restore(ctx: TenantCtx, id: string, version: number) {
    return this.tx(ctx, async (tx) => {
      const [old] = await tx.select({ data: aiExampleVersions.data }).from(aiExampleVersions)
        .where(and(eq(aiExampleVersions.exampleId, id), eq(aiExampleVersions.version, version))).limit(1);
      const data = examplePatchSchema.safeParse(old?.data);
      if (!old || !data.success) throw notFound("version");
      await this.write(tx, ctx, id, data.data, "ai.example_restored", { from: version });
    });
  }

  remove(ctx: TenantCtx, id: string) {
    return this.tx(ctx, async (tx) => {
      const [row] = await tx.delete(aiExamples).where(eq(aiExamples.id, id)).returning();
      if (!row) throw notFound("example");
      await this.record(tx, ctx, "ai.example_deleted", id, { name: row.name, before: snapshot(row) });
    });
  }
}
