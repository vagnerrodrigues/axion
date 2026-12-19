import { Body, Controller, Get, HttpCode, Param, Patch, Post, Req, UseGuards } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import type { Request } from "express";
import { Auth, AuthGuard, type AuthContext } from "./auth.guard.js";
import { AuthService } from "./auth.service.js";
import {
  acceptInvitationSchema, changePasswordSchema, discoverSchema, loginSchema, profileSchema, selectTenantSchema, signupSchema,
  type AcceptInvitationInput, type ChangePasswordInput, type LoginInput, type ProfileInput, type SignupInput,
} from "./auth.schemas.js";
import { ZodPipe } from "../common/zod.pipe.js";

const ipOf = (req: Request) => req.ip ?? null;

/** Limite estrito só onde há senha ou criação de conta (força bruta). /me e logout ficam no limite geral. */
// Limite estrito nas rotas de credencial (força bruta). Configurável só para testes e ambientes controlados.
const strict = Throttle({ default: { limit: Number(process.env.AUTH_RATE_LIMIT_PER_MIN ?? 10), ttl: 60_000 } });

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

  @Patch("me")
  @UseGuards(AuthGuard)
  updateMe(@Auth() a: AuthContext, @Body(new ZodPipe(profileSchema)) body: ProfileInput) {
    return this.auth.updateProfile(a.identityId, body);
  }

  @Post("password")
  @HttpCode(204)
  @strict
  @UseGuards(AuthGuard)
  async password(@Auth() a: AuthContext, @Body(new ZodPipe(changePasswordSchema)) body: ChangePasswordInput) {
    await this.auth.changePassword(a.identityId, a.sessionId, body);
  }

  @Get("invitations/:token")
  @strict
  invitation(@Param("token") token: string) {
    return this.auth.invitationPreview(token.slice(0, 200));
  }

  @Post("invitations/:token/accept")
  @strict
  accept(@Param("token") token: string, @Body(new ZodPipe(acceptInvitationSchema)) body: AcceptInvitationInput, @Req() req: Request) {
    return this.auth.acceptInvitation(token.slice(0, 200), body, ipOf(req));
  }

  @Post("logout")
  @HttpCode(204)
  @UseGuards(AuthGuard)
  async logout(@Auth() a: AuthContext) {
    await this.auth.logout(a.sessionId);
  }
}
