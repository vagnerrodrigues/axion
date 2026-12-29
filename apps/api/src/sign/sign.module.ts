import { Body, Controller, Delete, Get, Headers, HttpCode, Module, Param, ParseUUIDPipe, Post, Query, Req, Res } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import type { Request, Response } from "express";
import { AuditModule } from "../audit/audit.module.js";
import { AuthModule } from "../auth/auth.module.js";
import { Ctx, STAFF, Tenant, TenantGuard, type TenantCtx } from "../common/tenant.guard.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { readUpload, sendDownload } from "../desk/attachment-http.js";
import { DeskModule } from "../desk/desk.module.js";
import { SignPublicService, type Who } from "./sign.public.js";
import { refuseSchema, sendSchema, signSchema, uploadSchema, type Send, type Sign } from "./sign.schemas.js";
import { SignService } from "./sign.service.js";

const uuid = new ParseUUIDPipe();
const PER_MIN = Number(process.env.PUBLIC_RATE_LIMIT_PER_MIN ?? 10);
const limit = (n: number) => Throttle({ default: { ttl: 60_000, limit: n } });
const who = (req: Request): Who => ({ ip: req.ip ?? null, userAgent: req.headers["user-agent"] ?? null });

@Controller("sign/documents")
@Tenant(...STAFF)
export class SignController {
  constructor(private readonly svc: SignService) {}
  @Get() list(@Ctx() c: TenantCtx) { return this.svc.list(c); }
  @Get("clients") clients(@Ctx() c: TenantCtx) { return this.svc.clients(c); }
  /** Corpo bruto (application/octet-stream), nome do arquivo em ?name=. */
  @Post()
  upload(@Ctx() c: TenantCtx, @Query(new ZodPipe(uploadSchema)) q: { name: string }, @Headers("x-file-type") type: string | undefined, @Req() req: Request) {
    return this.svc.upload(c, q.name, readUpload(req, type).data);
  }
  @Get(":id") get(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.get(c, id); }
  @Get(":id/file")
  async file(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Query("version") v: string | undefined, @Res({ passthrough: true }) res: Response) {
    return sendDownload(res, await this.svc.file(c, id, v === "signed" ? "signed" : "original"));
  }
  @Post(":id/send") @HttpCode(200) send(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(sendSchema)) b: Send) { return this.svc.send(c, id, b); }
  @Post(":id/signers/:signerId/link") @HttpCode(200)
  renew(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Param("signerId", uuid) s: string) { return this.svc.renew(c, id, s); }
  @Post(":id/cancel") @HttpCode(200) cancel(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.cancel(c, id); }
  @Delete(":id") @HttpCode(204) async remove(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { await this.svc.remove(c, id); }
}

/** Páginas abertas: quem assina não precisa de conta. O segredo do link é a credencial. */
@Controller("public/sign")
export class PublicSignController {
  constructor(private readonly svc: SignPublicService) {}
  @Get("verify/:code") @limit(PER_MIN * 3) verify(@Param("code") code: string) { return this.svc.verify(code.slice(0, 40)); }
  @Get(":token") @limit(PER_MIN * 6) view(@Param("token") t: string, @Req() req: Request) { return this.svc.view(t.slice(0, 200), who(req)); }
  @Get(":token/file") @limit(PER_MIN * 3)
  async file(@Param("token") t: string, @Res({ passthrough: true }) res: Response) { return sendDownload(res, await this.svc.file(t.slice(0, 200))); }
  @Post(":token/code") @HttpCode(200) @limit(PER_MIN) code(@Param("token") t: string, @Req() req: Request) { return this.svc.sendCode(t.slice(0, 200), who(req)); }
  @Post(":token") @HttpCode(200) @limit(PER_MIN)
  sign(@Param("token") t: string, @Body(new ZodPipe(signSchema)) b: Sign, @Req() req: Request) { return this.svc.sign(t.slice(0, 200), b, who(req)); }
  @Post(":token/refuse") @HttpCode(200) @limit(PER_MIN)
  refuse(@Param("token") t: string, @Body(new ZodPipe(refuseSchema)) b: { reason: string }, @Req() req: Request) { return this.svc.refuse(t.slice(0, 200), b.reason, who(req)); }
}

@Module({ imports: [AuthModule, AuditModule, DeskModule], controllers: [SignController, PublicSignController], providers: [SignService, SignPublicService, TenantGuard] })
export class SignModule {}
