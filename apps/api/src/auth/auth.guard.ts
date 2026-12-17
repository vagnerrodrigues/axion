import { createParamDecorator, type CanActivate, type ExecutionContext, Injectable, UnauthorizedException } from "@nestjs/common";
import { and, eq, gt, isNull } from "drizzle-orm";
import { sessions, type Db } from "@axion/db";
import type { Request } from "express";
import { InjectDb } from "../db/db.module.js";
import { hashToken } from "./tokens.js";

export interface AuthContext {
  sessionId: string;
  identityId: string;
  tenantId: string | null;
}

type AuthedRequest = Request & { auth?: AuthContext };

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(@InjectDb() private readonly db: Db) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const header = req.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!token) throw new UnauthorizedException({ code: "unauthenticated" });
    const [s] = await this.db
      .select({ id: sessions.id, identityId: sessions.identityId, tenantId: sessions.tenantId })
      .from(sessions)
      .where(and(eq(sessions.tokenHash, hashToken(token)), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date())))
      .limit(1);
    if (!s) throw new UnauthorizedException({ code: "unauthenticated" });
    req.auth = { sessionId: s.id, identityId: s.identityId, tenantId: s.tenantId };
    return true;
  }
}

export const Auth = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthContext => {
  const req = ctx.switchToHttp().getRequest<AuthedRequest>();
  if (!req.auth) throw new UnauthorizedException({ code: "unauthenticated" });
  return req.auth;
});
