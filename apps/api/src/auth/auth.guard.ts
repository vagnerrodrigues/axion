import { createParamDecorator, type CanActivate, type ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { sessions, withContext, type Db } from "@axion/db";
import type { Request, Response } from "express";
import { InjectDb } from "../db/db.module.js";
import { clearSupportCookie, CSRF_HEADER, sessionTokensFrom } from "./session-cookie.js";
import { API_SCOPE_KEY, API_TOKEN_PREFIX, type ScopedRoute } from "./api-scope.js";
import { hashToken } from "./tokens.js";

export interface AuthContext {
  sessionId: string;
  token: string;
  identityId: string;
  tenantId: string | null;
  mfaPending: boolean;
  /** Sessão de suporte: operador dentro da organização por autorização dela (somente leitura). */
  supportGrantId: string | null;
  apiToken?: { id: string; name: string };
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
    if (candidates[0]!.via === "bearer" && candidates[0]!.token.startsWith(API_TOKEN_PREFIX)) return this.byApiToken(ctx, req, candidates[0]!.token);
    if (candidates[0]!.via === "cookie" && !["GET", "HEAD", "OPTIONS"].includes(req.method) && req.headers[CSRF_HEADER] !== "1")
      throw new ForbiddenException({ code: "csrf" });
    let s: { id: string; identityId: string; tenantId: string | null; mfaPending: boolean; supportGrantId: string | null; lastSeenAt: Date | null } | undefined;
    let token = "";
    for (const c of candidates) {
      [s] = await this.db
        .select({ id: sessions.id, identityId: sessions.identityId, tenantId: sessions.tenantId, mfaPending: sessions.mfaPending, supportGrantId: sessions.supportGrantId,
          lastSeenAt: sessions.lastSeenAt })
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
    // "Sessões ativas": de onde veio e último uso, gravado no máximo a cada 5 minutos.
    if (!s.lastSeenAt || Date.now() - s.lastSeenAt.getTime() > 300_000)
      await this.db.update(sessions).set({ lastSeenAt: new Date(), userAgent: req.headers["user-agent"]?.slice(0, 400) ?? null, ip: req.ip ?? null })
        .where(eq(sessions.id, s.id));
    req.auth = { sessionId: s.id, token, identityId: s.identityId, tenantId: s.tenantId, mfaPending: s.mfaPending, supportGrantId: s.supportGrantId };
    return true;
  }

  /** Token de API só entra em rota marcada com @ApiScope, e só com o escopo dela. O resto (conta, equipe, tokens) é negado. */
  private async byApiToken(ctx: ExecutionContext, req: AuthedRequest, token: string) {
    const [t] = await withContext(this.db, {}, (tx) => tx.execute(sql`SELECT * FROM api_token_resolve(${hashToken(token)})`)) as unknown as
      { id: string; tenant_id: string; identity_id: string; name: string; scopes: string[] }[];
    if (!t) throw new UnauthorizedException({ code: "invalid_token" });
    const route = this.reflector.get<ScopedRoute | undefined>(API_SCOPE_KEY, ctx.getHandler());
    if (!route) throw new ForbiddenException({ code: "token_not_allowed" });
    if (!t.scopes.includes(route.scope)) throw new ForbiddenException({ code: "missing_scope", scope: route.scope });
    req.auth = { sessionId: t.id, token, identityId: t.identity_id, tenantId: t.tenant_id, mfaPending: false, supportGrantId: null, apiToken: { id: t.id, name: t.name } };
    return true;
  }
}

export const Auth = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthContext => {
  const req = ctx.switchToHttp().getRequest<AuthedRequest>();
  if (!req.auth) throw new UnauthorizedException({ code: "unauthenticated" });
  return req.auth;
});
