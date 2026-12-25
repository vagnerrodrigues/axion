import { Body, Controller, Get, HttpCode, Injectable, Post } from "@nestjs/common";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { memberships, notifications, withContext, type Db, type Tx } from "@axion/db";
import { Ctx, Tenant, type Role, type TenantCtx } from "../common/tenant.guard.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { InjectDb } from "../db/db.module.js";

export interface Notice { kind: string; title: string; body?: string | null; link?: string | null; data?: Record<string, unknown> }

/** Avisos dentro do produto. Cada pessoa lê e marca só os próprios. */
@Injectable()
export class NotificationsService {
  constructor(@InjectDb() private readonly db: Db) {}

  /** Grava na transação de quem avisa. Só pessoas ativas da equipe recebem; repetidos viram um. Devolve quantas. */
  async send(tx: Tx, tenantId: string, to: { identityIds?: (string | null | undefined)[]; roles?: Role[] }, n: Notice) {
    const direct = [...new Set((to.identityIds ?? []).filter((x): x is string => !!x))];
    const staff = await tx.select({ id: memberships.identityId, role: memberships.role }).from(memberships)
      .where(and(eq(memberships.tenantId, tenantId), isNull(memberships.deactivatedAt), inArray(memberships.role, ["admin", "manager", "coordinator", "technician"])));
    const who = staff.filter((m) => direct.includes(m.id) || to.roles?.includes(m.role));
    if (who.length) await tx.insert(notifications).values(who.map((m) => ({
      tenantId, identityId: m.id, kind: n.kind, title: n.title.slice(0, 200), body: n.body?.slice(0, 2000) ?? null, link: n.link ?? null, data: n.data ?? {} })));
    return who.length;
  }

  list(ctx: TenantCtx) {
    return withContext(this.db, ctx, async (tx) => {
      const mine = and(eq(notifications.tenantId, ctx.tenantId), eq(notifications.identityId, ctx.identityId));
      const items = await tx.select({ id: notifications.id, kind: notifications.kind, title: notifications.title, body: notifications.body, link: notifications.link,
        data: notifications.data, readAt: notifications.readAt, createdAt: notifications.createdAt })
        .from(notifications).where(mine).orderBy(desc(notifications.createdAt)).limit(30);
      const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(notifications).where(and(mine, isNull(notifications.readAt))) as [{ n: number }];
      return { items, unread: n };
    });
  }

  read(ctx: TenantCtx, ids?: string[]) {
    return withContext(this.db, ctx, async (tx) => {
      await tx.update(notifications).set({ readAt: new Date() }).where(and(eq(notifications.tenantId, ctx.tenantId), eq(notifications.identityId, ctx.identityId),
        isNull(notifications.readAt), ids ? inArray(notifications.id, ids) : undefined));
    });
  }
}

const readSchema = z.object({ ids: z.array(z.uuid()).min(1).max(100).optional() });

@Controller("notifications")
// Cada pessoa só lê e marca os próprios avisos, então o solicitante do portal também entra.
@Tenant("admin", "manager", "coordinator", "technician", "requester")
export class NotificationsController {
  constructor(private readonly svc: NotificationsService) {}
  @Get() list(@Ctx() c: TenantCtx) { return this.svc.list(c); }
  @Post("read") @HttpCode(204) read(@Ctx() c: TenantCtx, @Body(new ZodPipe(readSchema)) b: { ids?: string[] }) { return this.svc.read(c, b.ids); }
}
