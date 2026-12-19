import { createParamDecorator, type CanActivate, type ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { and, eq, gt, isNull } from "drizzle-orm";
import { sessions, type Db } from "@axion/db";
import type { Request, Response } from "express";
import { InjectDb } from "../db/db.module.js";
import { clearSupportCookie, CSRF_HEADER, sessionTokensFrom } from "./session-cookie.js";
import { hashToken } from "./tokens.js";

export interface AuthContext {
  sessionId: string;
  token: string;
  identityId: string;
  tenantId: string | null;
  mfaPending: boolean;
  /** Sessão de suporte: operador dentro da organização por autorização dela (somente leitura). */
  supportGrantId: string | null;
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
    const candidates = sessionTokensFrom(req);
    if (!candidates.length) throw new UnauthorizedException({ code: "unauthenticated" });
    if (candidates[0]!.via === "cookie" && !["GET", "HEAD", "OPTIONS"].includes(req.method) && req.headers[CSRF_HEADER] !== "1")
      throw new ForbiddenException({ code: "csrf" });
    let s: { id: string; identityId: string; tenantId: string | null; mfaPending: boolean; supportGrantId: string | null } | undefined;
    let token = "";
    for (const c of candidates) {
      [s] = await this.db
        .select({ id: sessions.id, identityId: sessions.identityId, tenantId: sessions.tenantId, mfaPending: sessions.mfaPending, supportGrantId: sessions.supportGrantId })
        .from(sessions)
        .where(and(eq(sessions.tokenHash, hashToken(c.token)), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date())))
        .limit(1);
      if (s) { token = c.token; break; }
      // modo suporte expirado ou encerrado: some o cookie e volta para a sessão do operador
      if (c.support) clearSupportCookie(ctx.switchToHttp().getResponse<Response>());
    }
    if (!s) throw new UnauthorizedException({ code: "unauthenticated" });
    if (s.mfaPending && !this.reflector.getAllAndOverride<boolean>(MFA_PENDING_KEY, [ctx.getHandler(), ctx.getClass()]))
      throw new UnauthorizedException({ code: "mfa_required" });
    req.auth = { sessionId: s.id, token, identityId: s.identityId, tenantId: s.tenantId, mfaPending: s.mfaPending, supportGrantId: s.supportGrantId };
    return true;
  }
}

export const Auth = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthContext => {
  const req = ctx.switchToHttp().getRequest<AuthedRequest>();
  if (!req.auth) throw new UnauthorizedException({ code: "unauthenticated" });
  return req.auth;
});
