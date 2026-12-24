import { withContext, type Db, type Tx } from "@axion/db";
import type { AuditService } from "../audit/audit.service.js";
import { mapDbError } from "../common/errors.js";
import { withToken, type TenantCtx } from "../common/tenant.guard.js";

/** Transação no contexto da organização e auditoria na mesma transação (regras do repositório). */
export abstract class ItsmBase {
  protected constructor(protected readonly db: Db, protected readonly audit: AuditService) {}

  protected tx<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>) {
    return withContext(this.db, { tenantId: ctx.tenantId, identityId: ctx.identityId || undefined }, fn).catch(mapDbError);
  }

  protected log(tx: Tx, ctx: TenantCtx, action: string, targetType: string, targetId: string, metadata?: Record<string, unknown>) {
    return this.audit.record(tx, { tenantId: ctx.tenantId, actorType: ctx.identityId ? "user" : "system", actorId: ctx.identityId || null, action, targetType, targetId, metadata: withToken(ctx, metadata), ip: ctx.ip });
  }
}

/** Situação geral a partir das decisões: uma rejeição basta para rejeitar; aprovado só com todos. */
export function overallDecision(statuses: string[]): "pending" | "approved" | "rejected" {
  if (statuses.includes("rejected")) return "rejected";
  if (statuses.length && statuses.every((s) => s === "approved")) return "approved";
  return "pending";
}
