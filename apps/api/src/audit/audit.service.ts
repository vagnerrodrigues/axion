import { Injectable } from "@nestjs/common";
import { auditEvents, type Tx } from "@axion/db";

export interface AuditInput {
  tenantId: string;
  actorType: "user" | "agent" | "system";
  actorId?: string | null;
  action: string;
  targetType?: string;
  targetId?: string;
  metadata?: Record<string, unknown>;
  ip?: string | null;
}

/** Grava eventos de auditoria na mesma transação da ação auditada. */
@Injectable()
export class AuditService {
  async record(tx: Tx, e: AuditInput): Promise<void> {
    await tx.insert(auditEvents).values({
      tenantId: e.tenantId,
      actorType: e.actorType,
      actorId: e.actorId ?? null,
      action: e.action,
      targetType: e.targetType ?? null,
      targetId: e.targetId ?? null,
      metadata: e.metadata ?? {},
      ip: e.ip ?? null,
    });
  }
}
