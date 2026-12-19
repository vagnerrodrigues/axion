import {
  type CanActivate, createParamDecorator, type ExecutionContext, ForbiddenException, Injectable, SetMetadata,
  UnauthorizedException, UseGuards, applyDecorators,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { and, eq, isNull } from "drizzle-orm";
import { memberships, tenants, withContext, type Db } from "@axion/db";
import type { Request } from "express";
import { AuthGuard, type AuthContext } from "../auth/auth.guard.js";
import { InjectDb } from "../db/db.module.js";
import { trialExpired } from "../platform/modules.js";

export type Role = "admin" | "manager" | "coordinator" | "technician" | "requester";
export const STAFF: Role[] = ["admin", "manager", "coordinator", "technician"];
export const MANAGERS: Role[] = ["admin", "manager"];

export interface TenantCtx {
  tenantId: string;
  identityId: string;
  role: Role;
  ip: string | null;
}

const ROLES_KEY = "axion:roles";
type Req = Request & { auth?: AuthContext; tenant?: TenantCtx };

/** Exige sessão com tenant escolhido e papel ativo nesse tenant. */
@Injectable()
export class TenantGuard implements CanActivate {
  constructor(@InjectDb() private readonly db: Db, private readonly reflector: Reflector) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Req>();
    const auth = req.auth;
    if (!auth) throw new UnauthorizedException({ code: "unauthenticated" });
    if (!auth.tenantId) throw new ForbiddenException({ code: "tenant_not_selected" });
    const [m] = await withContext(this.db, { tenantId: auth.tenantId, identityId: auth.identityId }, (tx) =>
      tx.select({ role: memberships.role, status: tenants.status, plan: tenants.plan, trialEndsAt: tenants.trialEndsAt }).from(memberships)
        .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
        .where(and(eq(memberships.tenantId, auth.tenantId!), eq(memberships.identityId, auth.identityId), isNull(memberships.deactivatedAt)))
        .limit(1));
    if (!m) throw new ForbiddenException({ code: "not_a_member" });
    if (m.status !== "active") throw new ForbiddenException({ code: "tenant_suspended" });
    if (trialExpired(m)) throw new ForbiddenException({ code: "trial_expired" });
    const allowed = this.reflector.getAllAndOverride<Role[] | undefined>(ROLES_KEY, [ctx.getHandler(), ctx.getClass()]);
    if (allowed && !allowed.includes(m.role as Role)) throw new ForbiddenException({ code: "forbidden_role" });
    req.tenant = { tenantId: auth.tenantId, identityId: auth.identityId, role: m.role as Role, ip: req.ip ?? null };
    return true;
  }
}

/** Protege controller/rota: sessão + tenant + papéis permitidos. */
export const Tenant = (...roles: Role[]) =>
  applyDecorators(SetMetadata(ROLES_KEY, roles.length ? roles : undefined), UseGuards(AuthGuard, TenantGuard));

export const Ctx = createParamDecorator((_: unknown, ctx: ExecutionContext): TenantCtx => {
  const req = ctx.switchToHttp().getRequest<Req>();
  if (!req.tenant) throw new UnauthorizedException({ code: "unauthenticated" });
  return req.tenant;
});

/** Restringe papéis numa rota de um controller já protegido por @Tenant. */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);
