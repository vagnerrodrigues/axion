/**
 * Especialistas (ADR-046): a organização escreve instruções para um assunto e as palavras que o identificam.
 * A pergunta que bater recebe as instruções dele. Permissões e ferramentas não mudam.
 */
import { ConflictException, Injectable } from "@nestjs/common";
import { asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { aiAgents, withContext, type Db, type Tx } from "@axion/db";
import { AuditService } from "../../audit/audit.service.js";
import { mapDbError, notFound } from "../../common/errors.js";
import type { TenantCtx } from "../../common/tenant.guard.js";
import { InjectDb } from "../../db/db.module.js";
import { agentFor, loadConfig, MODULES, type Module } from "../behavior.js";

export const MAX_AGENTS = 10;
const fields = {
  name: z.string().trim().min(1).max(60),
  instructions: z.string().trim().min(1).max(1500),
  keywords: z.array(z.string().trim().min(2).max(40)).min(1).max(20),
  modules: z.array(z.enum(MODULES)).min(1),
  active: z.boolean(),
};
export const agentSchema = z.object({ ...fields, active: fields.active.default(true) });
export const agentPatchSchema = z.object(fields).partial();
export type AgentInput = z.infer<typeof agentSchema>;
export type AgentPatch = z.infer<typeof agentPatchSchema>;

const snapshot = (a: AgentInput) => ({ title: a.name, content: a.instructions, keywords: a.keywords, modules: a.modules, active: a.active });

@Injectable()
export class AgentsService {
  constructor(@InjectDb() private readonly db: Db, private readonly audit: AuditService) {}

  private tx<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>) {
    return withContext(this.db, { tenantId: ctx.tenantId, identityId: ctx.identityId }, fn).catch(mapDbError);
  }
  private record(tx: Tx, ctx: TenantCtx, action: string, id: string, metadata: Record<string, unknown>) {
    return this.audit.record(tx, { tenantId: ctx.tenantId, actorType: "user", actorId: ctx.identityId, action, targetType: "ai_agent", targetId: id, metadata, ip: ctx.ip });
  }

  list(ctx: TenantCtx) {
    return this.tx(ctx, async (tx) => ({ max: MAX_AGENTS, items: await tx.select().from(aiAgents).orderBy(asc(aiAgents.createdAt), asc(aiAgents.id)) }));
  }

  match(ctx: TenantCtx, module: Module, question: string) {
    return this.tx(ctx, async (tx) => ({ agent: agentFor(await loadConfig(tx), module, question)?.name ?? null }));
  }

  create(ctx: TenantCtx, input: AgentInput) {
    return this.tx(ctx, async (tx) => {
      const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(aiAgents) as [{ n: number }];
      if (n >= MAX_AGENTS) throw new ConflictException({ code: "agent_limit" });
      const [row] = await tx.insert(aiAgents).values({ tenantId: ctx.tenantId, createdBy: ctx.identityId, ...input }).returning();
      await this.record(tx, ctx, "ai.agent_created", row!.id, { after: snapshot(input) });
      return row!;
    });
  }

  update(ctx: TenantCtx, id: string, patch: AgentPatch) {
    return this.tx(ctx, async (tx) => {
      const [before] = await tx.select().from(aiAgents).where(eq(aiAgents.id, id)).limit(1);
      if (!before) throw notFound("agent");
      const [row] = await tx.update(aiAgents).set({ ...patch, updatedAt: new Date() }).where(eq(aiAgents.id, id)).returning();
      await this.record(tx, ctx, "ai.agent_updated", id, { before: snapshot(before), after: snapshot(row!) });
      return row!;
    });
  }

  remove(ctx: TenantCtx, id: string) {
    return this.tx(ctx, async (tx) => {
      const [row] = await tx.delete(aiAgents).where(eq(aiAgents.id, id)).returning();
      if (!row) throw notFound("agent");
      await this.record(tx, ctx, "ai.agent_deleted", id, { before: snapshot(row) });
    });
  }
}
