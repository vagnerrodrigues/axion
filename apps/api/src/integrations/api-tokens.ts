import { randomBytes } from "node:crypto";
import { Body, Controller, Delete, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Post } from "@nestjs/common";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { apiTokens, identities, type Db } from "@axion/db";
import { AuditService } from "../audit/audit.service.js";
import { API_SCOPES, API_TOKEN_PREFIX } from "../auth/api-scope.js";
import { hashToken } from "../auth/tokens.js";
import { notFound } from "../common/errors.js";
import { Ctx, Tenant, type TenantCtx } from "../common/tenant.guard.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { InjectDb } from "../db/db.module.js";
import { ItsmBase } from "../itsm/itsm.base.js";

const createSchema = z.object({
  name: z.string().trim().min(1).max(120), scopes: z.array(z.enum(API_SCOPES)).min(1).transform((s) => [...new Set(s)]),
  /** null = sem validade. */
  expiresInDays: z.number().int().min(1).max(730).nullable().default(365),
});
type Create = z.infer<typeof createSchema>;

const PUBLIC = { id: apiTokens.id, name: apiTokens.name, hint: apiTokens.hint, scopes: apiTokens.scopes, expiresAt: apiTokens.expiresAt, lastUsedAt: apiTokens.lastUsedAt, createdAt: apiTokens.createdAt };

/** Tokens para outros sistemas usarem a API. O token aparece uma vez, ao criar; no banco fica só o hash. */
@Injectable()
export class ApiTokensService extends ItsmBase {
  constructor(@InjectDb() db: Db, audit: AuditService) { super(db, audit); }

  list(ctx: TenantCtx) {
    return this.tx(ctx, (tx) => tx.select({ ...PUBLIC, createdBy: identities.name }).from(apiTokens).leftJoin(identities, eq(identities.id, apiTokens.identityId))
      .where(isNull(apiTokens.revokedAt)).orderBy(desc(apiTokens.createdAt)).limit(200));
  }

  create(ctx: TenantCtx, input: Create) {
    const token = `${API_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
    return this.tx(ctx, async (tx) => {
      const [row] = await tx.insert(apiTokens).values({ tenantId: ctx.tenantId, identityId: ctx.identityId, name: input.name, hint: token.slice(-4), tokenHash: hashToken(token), scopes: input.scopes,
        expiresAt: input.expiresInDays ? new Date(Date.now() + input.expiresInDays * 86_400_000) : null }).returning(PUBLIC);
      await this.log(tx, ctx, "api_token.created", "api_token", row!.id, { name: input.name, scopes: input.scopes, expiresAt: row!.expiresAt });
      return { ...row!, token };
    });
  }

  revoke(ctx: TenantCtx, id: string) {
    return this.tx(ctx, async (tx) => {
      const [row] = await tx.update(apiTokens).set({ revokedAt: sql`now()` }).where(and(eq(apiTokens.id, id), isNull(apiTokens.revokedAt))).returning({ name: apiTokens.name });
      if (!row) throw notFound("api_token");
      await this.log(tx, ctx, "api_token.revoked", "api_token", id, { name: row.name });
    });
  }
}

/** Só administrador: o token vale como a pessoa que criou. Um token não cria nem lista tokens. */
@Controller("api-tokens")
@Tenant("admin")
export class ApiTokensController {
  constructor(private readonly svc: ApiTokensService) {}
  @Get() list(@Ctx() c: TenantCtx) { return this.svc.list(c); }
  @Post() create(@Ctx() c: TenantCtx, @Body(new ZodPipe(createSchema)) b: Create) { return this.svc.create(c, b); }
  @Delete(":id") @HttpCode(204) revoke(@Ctx() c: TenantCtx, @Param("id", new ParseUUIDPipe({ version: undefined })) id: string) { return this.svc.revoke(c, id); }
}
