import { Body, Controller, ForbiddenException, Get, HttpCode, Param, Patch, Post, Req, Res, UseGuards } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import type { Request, Response } from "express";
import { clearSessionCookie, clearSupportCookie, setSessionCookie } from "./session-cookie.js";
import { AllowMfaPending, Auth, AuthGuard, type AuthContext } from "./auth.guard.js";
import { AuthService, signupMode } from "./auth.service.js";
import {
  acceptInvitationSchema, changePasswordSchema, discoverSchema, loginSchema, mfaCodeSchema, mfaDisableSchema, mfaSetupSchema,
  passwordResetRequestSchema, passwordResetSchema, profileSchema, selectTenantSchema, signupSchema,
  type AcceptInvitationInput, type ChangePasswordInput, type LoginInput, type MfaCodeInput, type MfaDisableInput, type MfaSetupInput,
  type ProfileInput, type SignupInput,
} from "./auth.schemas.js";
import { ZodPipe } from "../common/zod.pipe.js";

const ipOf = (req: Request) => req.ip ?? null;

// Limite estrito nas rotas de credencial (força bruta). Configurável só para testes e ambientes controlados.
const strict = Throttle({ default: { limit: Number(process.env.AUTH_RATE_LIMIT_PER_MIN ?? 10), ttl: 60_000 } });

@Controller("auth")
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post("signup")
  @strict
  async signup(@Body(new ZodPipe(signupSchema)) body: SignupInput, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const mode = signupMode();
    if (mode === "closed") throw new ForbiddenException({ code: "signup_closed" });
    if (mode === "approval") { res.status(202); return this.auth.requestTenant(body); }
    const r = await this.auth.signup(body, ipOf(req));
    setSessionCookie(res, r.token);
    return r;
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
  async login(@Body(new ZodPipe(loginSchema)) body: LoginInput, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const r = await this.auth.login(body, ipOf(req));
    setSessionCookie(res, r.token, r.status === "mfa_required" ? 10 * 60_000 : undefined);
    return r;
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
    return this.auth.me(a.identityId, a.tenantId, a.supportGrantId);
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
  async accept(@Param("token") token: string, @Body(new ZodPipe(acceptInvitationSchema)) body: AcceptInvitationInput, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const r = await this.auth.acceptInvitation(token.slice(0, 200), body, ipOf(req));
    setSessionCookie(res, r.token);
    return r;
  }

  // ---- Redefinição de senha ----
  @Post("password-reset")
  @strict
  @HttpCode(200)
  resetRequest(@Body(new ZodPipe(passwordResetRequestSchema)) body: { email: string }, @Req() req: Request) { return this.auth.passwordResetRequest(body.email, ipOf(req)); }

  @Get("password-reset/:token")
  @strict
  resetPeek(@Param("token") token: string) { return this.auth.passwordResetPeek(token.slice(0, 200)); }

  @Post("password-reset/:token")
  @strict
  @HttpCode(204)
  async resetComplete(@Param("token") token: string, @Body(new ZodPipe(passwordResetSchema)) body: { newPassword: string }) {
    await this.auth.passwordResetComplete(token.slice(0, 200), body.newPassword);
  }

  // ---- MFA ----
  @Post("mfa/verify")
  @strict
  @HttpCode(200)
  @AllowMfaPending()
  @UseGuards(AuthGuard)
  async verifyMfa(@Auth() a: AuthContext, @Body(new ZodPipe(mfaCodeSchema)) body: MfaCodeInput, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const r = await this.auth.verifyMfa(a.sessionId, a.identityId, a.token, body.code, ipOf(req));
    setSessionCookie(res, a.token);
    return r;
  }

  @Post("mfa/setup")
  @strict
  @HttpCode(200)
  @UseGuards(AuthGuard)
  mfaSetup(@Auth() a: AuthContext, @Body(new ZodPipe(mfaSetupSchema)) body: MfaSetupInput) {
    return this.auth.mfaSetup(a.identityId, body.password);
  }

  @Post("mfa/enable")
  @strict
  @HttpCode(200)
  @UseGuards(AuthGuard)
  mfaEnable(@Auth() a: AuthContext, @Body(new ZodPipe(mfaCodeSchema)) body: MfaCodeInput, @Req() req: Request) {
    return this.auth.mfaEnable(a.identityId, a.tenantId, body.code, ipOf(req));
  }

  @Post("mfa/disable")
  @strict
  @HttpCode(204)
  @UseGuards(AuthGuard)
  async mfaDisable(@Auth() a: AuthContext, @Body(new ZodPipe(mfaDisableSchema)) body: MfaDisableInput, @Req() req: Request) {
    await this.auth.mfaDisable(a.identityId, a.tenantId, body, ipOf(req));
  }

  @Post("logout")
  @HttpCode(204)
  @AllowMfaPending()
  @UseGuards(AuthGuard)
  async logout(@Auth() a: AuthContext, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(a.sessionId);
    clearSupportCookie(res);
    // Em modo suporte, "sair" encerra só o modo suporte: a sessão do operador continua.
    if (!a.supportGrantId) clearSessionCookie(res);
  }
}
