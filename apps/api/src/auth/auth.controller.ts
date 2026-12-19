import { Body, Controller, Get, HttpCode, Post, Req, UseGuards } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import type { Request } from "express";
import { Auth, AuthGuard, type AuthContext } from "./auth.guard.js";
import { AuthService } from "./auth.service.js";
import { discoverSchema, loginSchema, selectTenantSchema, signupSchema, type LoginInput, type SignupInput } from "./auth.schemas.js";
import { ZodPipe } from "../common/zod.pipe.js";

const ipOf = (req: Request) => req.ip ?? null;

/** Limite estrito só onde há senha ou criação de conta (força bruta). /me e logout ficam no limite geral. */
const strict = Throttle({ default: { limit: 10, ttl: 60_000 } });

@Controller("auth")
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post("signup")
  @strict
  signup(@Body(new ZodPipe(signupSchema)) body: SignupInput, @Req() req: Request) {
    return this.auth.signup(body, ipOf(req));
  }

  @Post("discover")
  @strict
  @HttpCode(200)
  discover(@Body(new ZodPipe(discoverSchema)) body: { email: string }) {
    return this.auth.discover(body.email);
  }

  @Post("login")
  @strict
  @HttpCode(200)
  login(@Body(new ZodPipe(loginSchema)) body: LoginInput, @Req() req: Request) {
    return this.auth.login(body, ipOf(req));
  }

  @Post("select-tenant")
  @strict
  @HttpCode(200)
  @UseGuards(AuthGuard)
  selectTenant(@Auth() a: AuthContext, @Body(new ZodPipe(selectTenantSchema)) body: { tenantId: string }, @Req() req: Request) {
    return this.auth.selectTenant(a.sessionId, a.identityId, body.tenantId, ipOf(req));
  }

  @Get("me")
  @UseGuards(AuthGuard)
  me(@Auth() a: AuthContext) {
    return this.auth.me(a.identityId, a.tenantId);
  }

  @Post("logout")
  @HttpCode(204)
  @UseGuards(AuthGuard)
  async logout(@Auth() a: AuthContext) {
    await this.auth.logout(a.sessionId);
  }
}
