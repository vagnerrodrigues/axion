import { createParamDecorator, type CanActivate, type ExecutionContext, Injectable, SetMetadata, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { and, eq, gt, isNull } from "drizzle-orm";
import { sessions, type Db } from "@axion/db";
import type { Request } from "express";
import { InjectDb } from "../db/db.module.js";
import { hashToken } from "./tokens.js";

export interface AuthContext {
  sessionId: string;
  identityId: string;
  tenantId: string | null;
  mfaPending: boolean;
}

const MFA_PENDING_KEY = "axion:allowMfaPending";
/** Rota aceita sessão que ainda não passou pelo código de MFA (só a própria verificação e o logout). */
export const AllowMfaPending = () => SetMetadata(MFA_PENDING_KEY, true);

type AuthedRequest = Request & { auth?: AuthContext };

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(@InjectDb() private readonly db: Db, private readonly reflector: Reflector) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const header = req.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!token) throw new UnauthorizedException({ code: "unauthenticated" });
    const [s] = await this.db
      .select({ id: sessions.id, identityId: sessions.identityId, tenantId: sessions.tenantId, mfaPending: sessions.mfaPending })
      .from(sessions)
      .where(and(eq(sessions.tokenHash, hashToken(token)), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date())))
      .limit(1);
    if (!s) throw new UnauthorizedException({ code: "unauthenticated" });
    if (s.mfaPending && !this.reflector.getAllAndOverride<boolean>(MFA_PENDING_KEY, [ctx.getHandler(), ctx.getClass()]))
      throw new UnauthorizedException({ code: "mfa_required" });
    req.auth = { sessionId: s.id, identityId: s.identityId, tenantId: s.tenantId, mfaPending: s.mfaPending };
    return true;
  }
}

export const Auth = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthContext => {
  const req = ctx.switchToHttp().getRequest<AuthedRequest>();
  if (!req.auth) throw new UnauthorizedException({ code: "unauthenticated" });
  return req.auth;
});
