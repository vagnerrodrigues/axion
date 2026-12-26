import { ConflictException, Injectable } from "@nestjs/common";
import { and, asc, desc, eq, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { aiContext, aiContextVersions, aiTeachMessages, aiFeedback, aiGuidance, auditEvents, identities, withContext, type Db, type Tx } from "@axion/db";
import { AuditService } from "../../audit/audit.service.js";
import { mapDbError, notFound } from "../../common/errors.js";
import type { TenantCtx } from "../../common/tenant.guard.js";
import { TEACH_TARGETS } from "../teach.prompt.js";
import { InjectDb } from "../../db/db.module.js";

/**
 * Teto do texto das orientações ativas que um público recebe. Elas entram em toda pergunta:
 * no modelo próprio em CPU, texto demais vira espera.
 */
export const GUIDANCE_BUDGET = 4000;

const fields = {
  title: z.string().trim().min(1).max(120),
  content: z.string().trim().min(1).max(2000),
  audience: z.enum(["all", "staff", "portal"]),
  active: z.boolean(),
};
/** Teto da soma dos campos do Contexto da IA: entra em toda pergunta, como as orientações. */
export const CONTEXT_BUDGET = 4000;
const block = z.string().trim().max(CONTEXT_BUDGET).default("");
export const contextSchema = z.object({ erp: block, addons: block, glossary: block, about: block, internal: block })
  .refine((c) => Object.values(c).join("").length <= CONTEXT_BUDGET, { path: ["about"], message: "context_limit" });
export type ContextInput = z.infer<typeof contextSchema>;

export const acceptSchema = z.object({ target: z.enum(TEACH_TARGETS), title: z.string().trim().min(1).max(120), content: z.string().trim().min(1).max(2000) });
export type AcceptInput = z.infer<typeof acceptSchema>;

export const guidanceSchema = z.object({ ...fields, audience: fields.audience.default("all"), active: fields.active.default(true), feedbackId: z.uuid().optional() });
export const guidancePatchSchema = z.object(fields).partial();
export type GuidanceInput = z.infer<typeof guidanceSchema>;
export type GuidancePatch = z.infer<typeof guidancePatchSchema>;

/** O que volta numa restauração. Fica na auditoria (só texto escrito pela própria organização). */
const snapshot = (g: Item) => ({ title: g.title, content: g.content, audience: g.audience, active: g.active });

type Item = { title: string; content: string; audience: "all" | "staff" | "portal"; active: boolean };
const usage = (items: Item[]) => {
  const of = (who: "staff" | "portal") => items.filter((i) => i.active && (i.audience === "all" || i.audience === who)).reduce((n, i) => n + i.title.length + i.content.length, 0);
  return { staff: of("staff"), portal: of("portal") };
};

/** O que ensina a IA: avaliações das respostas e orientações da organização. */
@Injectable()
export class TrainingService {
  constructor(@InjectDb() private readonly db: Db, private readonly audit: AuditService) {}

  private tx<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>) {
    return withContext(this.db, { tenantId: ctx.tenantId, identityId: ctx.identityId }, fn).catch(mapDbError);
  }
  private record(tx: Tx, ctx: TenantCtx, action: string, targetType: string, targetId: string, metadata?: Record<string, unknown>) {
    return this.audit.record(tx, { tenantId: ctx.tenantId, actorType: "user", actorId: ctx.identityId, action, targetType, targetId, metadata, ip: ctx.ip });
  }

  feedback(ctx: TenantCtx, filter: "pending" | "all") {
    // Pendente = não ajudou e ninguém tratou ainda.
    const pending = and(eq(aiFeedback.helped, false), isNull(aiFeedback.reviewedAt));
    return this.tx(ctx, async (tx) => {
      const [summary] = await tx.select({
        helped: sql<number>`count(*) FILTER (WHERE ${aiFeedback.helped})::int`,
        notHelped: sql<number>`count(*) FILTER (WHERE NOT ${aiFeedback.helped})::int`,
        pending: sql<number>`count(*) FILTER (WHERE ${pending})::int`,
      }).from(aiFeedback);
      const items = await tx.select({
        id: aiFeedback.id, audience: aiFeedback.audience, helped: aiFeedback.helped, correction: aiFeedback.correction,
        question: aiFeedback.question, answer: aiFeedback.answer, reviewedAt: aiFeedback.reviewedAt, createdAt: aiFeedback.createdAt, person: identities.name,
      }).from(aiFeedback).leftJoin(identities, eq(identities.id, aiFeedback.identityId))
        .where(filter === "pending" ? pending : undefined).orderBy(desc(aiFeedback.createdAt), desc(aiFeedback.id)).limit(100);
      return { summary: summary!, items };
    });
  }

  reviewed(ctx: TenantCtx, id: string) {
    return this.tx(ctx, async (tx) => {
      const [row] = await tx.update(aiFeedback).set({ reviewedAt: new Date() }).where(eq(aiFeedback.id, id)).returning({ id: aiFeedback.id });
      if (!row) throw notFound("feedback");
      await this.record(tx, ctx, "ai.feedback_reviewed", "ai_feedback", id);
    });
  }

  context(ctx: TenantCtx) {
    return this.tx(ctx, async (tx) => {
      const [row] = await tx.select().from(aiContext).limit(1);
      const { erp = "", addons = "", glossary = "", about = "", internal = "" } = row ?? {};
      return { erp, addons, glossary, about, internal, budget: CONTEXT_BUDGET, updatedAt: row?.updatedAt ?? null };
    });
  }

  saveContext(ctx: TenantCtx, input: ContextInput) {
    return this.tx(ctx, (tx) => this.writeContext(tx, ctx, input));
  }

  private async writeContext(tx: Tx, ctx: TenantCtx, input: ContextInput) {
    const values = { ...input, updatedBy: ctx.identityId, updatedAt: new Date() };
    await tx.insert(aiContext).values({ tenantId: ctx.tenantId, ...values }).onConflictDoUpdate({ target: aiContext.tenantId, set: values });
    await tx.insert(aiContextVersions).values({ tenantId: ctx.tenantId, data: input, createdBy: ctx.identityId });
    await this.audit.record(tx, { tenantId: ctx.tenantId, actorType: "user", actorId: ctx.identityId, action: "ai.context_saved", targetType: "tenant", targetId: ctx.tenantId,
      metadata: { chars: Object.fromEntries(Object.entries(input).map(([k, v]) => [k, v.length])) }, ip: ctx.ip });
  }

  contextVersions(ctx: TenantCtx) {
    return this.tx(ctx, (tx) => tx.select({ id: aiContextVersions.id, data: aiContextVersions.data, createdAt: aiContextVersions.createdAt, person: identities.name })
      .from(aiContextVersions).leftJoin(identities, eq(identities.id, aiContextVersions.createdBy)).orderBy(desc(aiContextVersions.createdAt), desc(aiContextVersions.id)).limit(20));
  }

  /** O que a pessoa aprovou no chat de ensino: vira orientação ou entra no fim do campo do contexto. */
  async accept(ctx: TenantCtx, id: string, input: AcceptInput) {
    return this.tx(ctx, async (tx) => {
      const [msg] = await tx.select().from(aiTeachMessages).where(eq(aiTeachMessages.id, id)).limit(1).for("update");
      if (!msg) throw notFound("message");
      if (msg.status !== "pending") throw new ConflictException({ code: "already_decided" });
      if (input.target === "guidance") {
        const item = { title: input.title, content: input.content, audience: "all" as const, active: true };
        await this.assertFits(tx, ctx, item);
        const [g] = await tx.insert(aiGuidance).values({ ...item, tenantId: ctx.tenantId, createdBy: ctx.identityId }).returning();
        await this.record(tx, ctx, "ai.guidance_created", "ai_guidance", g!.id, { after: snapshot(g!) });
      } else {
        // Trava por organização: dois "guardar" juntos não apagam um ao outro.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"ai_context:" + ctx.tenantId}))`);
        const [row] = await tx.select().from(aiContext).limit(1);
        const { erp = "", addons = "", glossary = "", about = "", internal = "" } = row ?? {};
        const next = { erp, addons, glossary, about, internal };
        next[input.target] = [next[input.target], input.content].filter(Boolean).join("\n");
        if (Object.values(next).join("").length > CONTEXT_BUDGET) throw new ConflictException({ code: "context_limit", budget: CONTEXT_BUDGET });
        await this.writeContext(tx, ctx, next);
      }
      await tx.update(aiTeachMessages).set({ status: "saved", proposal: input }).where(eq(aiTeachMessages.id, id));
    });
  }

  discard(ctx: TenantCtx, id: string) {
    return this.tx(ctx, async (tx) => {
      const [row] = await tx.update(aiTeachMessages).set({ status: "discarded" }).where(and(eq(aiTeachMessages.id, id), eq(aiTeachMessages.status, "pending"))).returning({ id: aiTeachMessages.id });
      if (!row) throw notFound("message");
    });
  }

  guidance(ctx: TenantCtx) {
    return this.tx(ctx, async (tx) => {
      const items = await tx.select().from(aiGuidance).orderBy(asc(aiGuidance.createdAt), asc(aiGuidance.id));
      return { items, budget: GUIDANCE_BUDGET, used: usage(items) };
    });
  }

  /** Recusa o que estoura o teto em vez de cortar calado. A trava evita que dois salvamentos passem juntos. */
  private async assertFits(tx: Tx, ctx: TenantCtx, item: Item, replacing?: string) {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"ai_guidance:" + ctx.tenantId}))`);
    if (!item.active) return;
    const others = await tx.select().from(aiGuidance).where(replacing ? ne(aiGuidance.id, replacing) : undefined);
    const used = usage([...others, item]);
    if ((item.audience !== "portal" && used.staff > GUIDANCE_BUDGET) || (item.audience !== "staff" && used.portal > GUIDANCE_BUDGET))
      throw new ConflictException({ code: "guidance_limit", budget: GUIDANCE_BUDGET });
  }

  create(ctx: TenantCtx, input: GuidanceInput) {
    return this.tx(ctx, async (tx) => {
      await this.assertFits(tx, ctx, input);
      const [row] = await tx.insert(aiGuidance).values({ ...input, tenantId: ctx.tenantId, createdBy: ctx.identityId }).returning();
      if (input.feedbackId) await tx.update(aiFeedback).set({ reviewedAt: new Date() }).where(eq(aiFeedback.id, input.feedbackId));
      await this.record(tx, ctx, "ai.guidance_created", "ai_guidance", row!.id, { after: snapshot(row!) });
      return row!;
    });
  }

  update(ctx: TenantCtx, id: string, patch: GuidancePatch) {
    return this.tx(ctx, async (tx) => {
      const [current] = await tx.select().from(aiGuidance).where(eq(aiGuidance.id, id)).limit(1);
      if (!current) throw notFound("guidance");
      await this.assertFits(tx, ctx, { ...current, ...patch }, id);
      const [row] = await tx.update(aiGuidance).set({ ...patch, updatedAt: new Date() }).where(eq(aiGuidance.id, id)).returning();
      await this.record(tx, ctx, "ai.guidance_updated", "ai_guidance", id, { before: snapshot(current), after: snapshot(row!) });
      return row!;
    });
  }

  remove(ctx: TenantCtx, id: string) {
    return this.tx(ctx, async (tx) => {
      const [row] = await tx.delete(aiGuidance).where(eq(aiGuidance.id, id)).returning();
      if (!row) throw notFound("guidance");
      await this.record(tx, ctx, "ai.guidance_deleted", "ai_guidance", id, { before: snapshot(row) });
    });
  }

  /** Volta uma regra ao que era antes de uma alteração ou exclusão registrada na auditoria. */
  restore(ctx: TenantCtx, eventId: number) {
    return this.tx(ctx, async (tx) => {
      const [event] = await tx.select({ targetId: auditEvents.targetId, metadata: auditEvents.metadata }).from(auditEvents)
        .where(and(eq(auditEvents.tenantId, ctx.tenantId), eq(auditEvents.id, eventId), eq(auditEvents.targetType, "ai_guidance"))).limit(1);
      const before = guidanceSchema.omit({ feedbackId: true }).safeParse(event?.metadata.before);
      if (!event?.targetId || !before.success) throw notFound("version");
      const [current] = await tx.select().from(aiGuidance).where(eq(aiGuidance.id, event.targetId)).limit(1);
      await this.assertFits(tx, ctx, before.data, current?.id);
      // Regra excluída volta como regra nova: o identificador antigo fica só no histórico.
      const [row] = current
        ? await tx.update(aiGuidance).set({ ...before.data, updatedAt: new Date() }).where(eq(aiGuidance.id, current.id)).returning()
        : await tx.insert(aiGuidance).values({ ...before.data, tenantId: ctx.tenantId, createdBy: ctx.identityId }).returning();
      await this.record(tx, ctx, "ai.guidance_restored", "ai_guidance", row!.id, { ...(current && { before: snapshot(current) }), after: snapshot(row!), fromEvent: eventId });
      return row!;
    });
  }
}
