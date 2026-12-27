import { randomUUID } from "node:crypto";
import {
  BadRequestException, Body, ConflictException, Controller, Delete, Get, Headers, HttpCode, Injectable, Module, NotFoundException, Param, ParseUUIDPipe,
  Patch, Post, Req, Res, UseGuards,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { and, desc, eq, gt, isNull, ne } from "drizzle-orm";
import type { Request, Response } from "express";
import { z } from "zod";
import { clientContacts, clientOrgs, identities, sessions, withContext, type Db, type Tx } from "@axion/db";
import { AuditService } from "../audit/audit.service.js";
import { Auth, AuthGuard, type AuthContext } from "../auth/auth.guard.js";
import { AuthModule } from "../auth/auth.module.js";
import { encryptionKey } from "../auth/totp.js";
import { AVATAR_THEMES } from "../common/avatar-themes.js";
import { Ctx, Tenant, TenantGuard, type TenantCtx } from "../common/tenant.guard.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { InjectDb } from "../db/db.module.js";
import { readUpload, sendImage } from "../desk/attachment-http.js";
import { AttachmentStore } from "../desk/attachment-store.js";
import { DeskModule } from "../desk/desk.module.js";
import { mailConfig } from "../mail/mail.config.js";
import { avatarInfo, MAX_AVATAR_BYTES, MAX_AVATAR_SIDE, MIN_AVATAR_SIDE } from "./avatar.js";
import { EVENTS, resolvePrefs } from "./preferences.js";

/** Só o que a própria pessoa pode mudar. `strict`: tentar mandar e-mail, cargo ou empresa é erro, não é ignorado. */
export const accountSchema = z.strictObject({
  name: z.string().trim().min(2).max(120).optional(),
  phone: z.union([z.string().trim().regex(/^\+?[\d\s().-]{6,30}$/), z.literal("")]).optional(),
});
const channels = z.strictObject({ portal: z.boolean().optional(), email: z.boolean().optional() });
export const preferencesSchema = z.strictObject({
  theme: z.enum(["dark", "light", "system"]).optional(),
  // null = volta a seguir o padrão da organização.
  assistantAvatar: z.enum(AVATAR_THEMES).nullable().optional(),
  notifications: z.strictObject(Object.fromEntries(EVENTS.map((e) => [e, channels.optional()])) as Record<(typeof EVENTS)[number], z.ZodOptional<typeof channels>>).optional(),
});
type AccountInput = z.infer<typeof accountSchema>;
type PreferencesInput = z.infer<typeof preferencesSchema>;

/** A conta da própria pessoa: tudo aqui é filtrado pela identidade da sessão, nunca por um id vindo de fora. */
@Injectable()
export class AccountService {
  constructor(@InjectDb() private readonly db: Db, private readonly audit: AuditService, private readonly store: AttachmentStore) {}

  private async contact(tx: Tx, identityId: string) {
    const [c] = await tx.select({ id: clientContacts.id, phone: clientContacts.phone, jobTitle: clientContacts.jobTitle, clientName: clientOrgs.name })
      .from(clientContacts).innerJoin(clientOrgs, eq(clientOrgs.id, clientContacts.clientOrgId))
      .where(and(eq(clientContacts.identityId, identityId), eq(clientContacts.status, "active"))).limit(1);
    return c ?? null;
  }

  private async identity(identityId: string) {
    const [i] = await this.db.select().from(identities).where(eq(identities.id, identityId)).limit(1);
    if (!i) throw new NotFoundException({ code: "account_not_found" });
    return i;
  }

  /** Grava na auditoria da organização em uso (a conta master, sem organização, não tem onde). */
  private async change<T>(a: AuthContext, action: string, metadata: Record<string, unknown> | undefined, fn: (tx: Tx) => Promise<T>) {
    const tenantId = a.supportGrantId ? null : a.tenantId;
    return withContext(this.db, { tenantId: tenantId ?? undefined, identityId: a.identityId }, async (tx) => {
      const out = await fn(tx);
      if (tenantId) await this.audit.record(tx, { tenantId, actorType: "user", actorId: a.identityId, action, targetType: "identity", targetId: a.identityId, metadata });
      return out;
    });
  }

  async get(a: AuthContext) {
    const i = await this.identity(a.identityId);
    const contact = a.tenantId && !a.supportGrantId
      ? await withContext(this.db, { tenantId: a.tenantId, identityId: a.identityId }, (tx) => this.contact(tx, a.identityId)) : null;
    return {
      name: i.name, email: i.email, createdAt: i.createdAt, mfaEnabled: !!i.mfaEnabledAt, mfaAvailable: !!encryptionKey(),
      contact: contact && { phone: contact.phone, jobTitle: contact.jobTitle, clientName: contact.clientName },
      theme: i.theme, assistantAvatar: i.assistantAvatar, notifications: resolvePrefs(i.notifyPrefs), emailAvailable: !!mailConfig(),
    };
  }

  /** Nome vale para a identidade e para a ficha de contato da própria pessoa; telefone só existe na ficha. */
  async update(ctx: TenantCtx, input: AccountInput) {
    await withContext(this.db, { tenantId: ctx.tenantId, identityId: ctx.identityId }, async (tx) => {
      const contact = await this.contact(tx, ctx.identityId);
      if (input.phone !== undefined && !contact) throw new ConflictException({ code: "no_contact" });
      if (input.name) await tx.update(identities).set({ name: input.name, updatedAt: new Date() }).where(eq(identities.id, ctx.identityId));
      const patch = { ...(input.name ? { name: input.name } : {}), ...(input.phone !== undefined ? { phone: input.phone || null } : {}) };
      if (contact && Object.keys(patch).length) await tx.update(clientContacts).set(patch).where(eq(clientContacts.id, contact.id));
      // Na auditoria vai o que mudou, não o valor: telefone é dado pessoal.
      await this.audit.record(tx, { tenantId: ctx.tenantId, actorType: "user", actorId: ctx.identityId, action: "account.profile_updated",
        targetType: "identity", targetId: ctx.identityId, metadata: { fields: Object.keys(input) } });
    });
  }

  async preferences(a: AuthContext, input: PreferencesInput) {
    const i = await this.identity(a.identityId);
    const next = { ...i.notifyPrefs };
    for (const e of EVENTS) if (input.notifications?.[e]) next[e] = { ...next[e], ...input.notifications[e] };
    await this.db.update(identities).set({ ...(input.theme ? { theme: input.theme } : {}), ...(input.assistantAvatar !== undefined ? { assistantAvatar: input.assistantAvatar } : {}), notifyPrefs: next, updatedAt: new Date() })
      .where(eq(identities.id, a.identityId));
    return { theme: input.theme ?? i.theme, assistantAvatar: input.assistantAvatar !== undefined ? input.assistantAvatar : i.assistantAvatar, notifications: resolvePrefs(next) };
  }

  // ---- Foto ----
  async setAvatar(a: AuthContext, data: Buffer) {
    if (data.length > MAX_AVATAR_BYTES) throw new BadRequestException({ code: "file_too_large" });
    const info = avatarInfo(data);
    if (!info) throw new BadRequestException({ code: "invalid_image" });
    const { width, height } = info;
    if (width !== height || width < MIN_AVATAR_SIDE || width > MAX_AVATAR_SIDE) throw new BadRequestException({ code: "invalid_dimensions" });
    const before = (await this.identity(a.identityId)).avatarKey;
    const key = `avatars/${a.identityId}/${randomUUID()}`;
    const now = new Date();
    await this.store.put(key, data);
    try {
      await this.change(a, "account.avatar_updated", undefined, (tx) =>
        tx.update(identities).set({ avatarKey: key, avatarUpdatedAt: now, updatedAt: now }).where(eq(identities.id, a.identityId)));
    } catch (e) { await this.store.remove(key); throw e; }
    if (before) await this.store.remove(before);
    return { avatarVersion: String(now.getTime()) };
  }

  async removeAvatar(a: AuthContext) {
    const { avatarKey } = await this.identity(a.identityId);
    if (!avatarKey) return;
    await this.change(a, "account.avatar_removed", undefined, (tx) =>
      tx.update(identities).set({ avatarKey: null, avatarUpdatedAt: null, updatedAt: new Date() }).where(eq(identities.id, a.identityId)));
    await this.store.remove(avatarKey);
  }

  async avatar(identityId: string) {
    const { avatarKey } = await this.identity(identityId);
    const data = avatarKey ? await this.store.get(avatarKey).catch(() => null) : null;
    if (!data) throw new NotFoundException({ code: "no_avatar" });
    return { fileName: "avatar", data };
  }

  // ---- Sessões ----
  private live(identityId: string) {
    return and(eq(sessions.identityId, identityId), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date()), eq(sessions.mfaPending, false), isNull(sessions.supportGrantId));
  }

  async sessions(a: AuthContext) {
    const rows = await this.db.select({ id: sessions.id, userAgent: sessions.userAgent, ip: sessions.ip, createdAt: sessions.createdAt, lastSeenAt: sessions.lastSeenAt })
      .from(sessions).where(this.live(a.identityId)).orderBy(desc(sessions.createdAt)).limit(50);
    return rows.map((r) => ({ ...r, current: r.id === a.sessionId }));
  }

  async revoke(a: AuthContext, id: string | null) {
    if (id === a.sessionId) throw new ConflictException({ code: "current_session" });
    const done = await this.change(a, "account.sessions_revoked", id ? { sessionId: id } : { all: true }, (tx) =>
      tx.update(sessions).set({ revokedAt: new Date() }).where(and(this.live(a.identityId), id ? eq(sessions.id, id) : ne(sessions.id, a.sessionId))).returning({ id: sessions.id }));
    if (id && !done.length) throw new NotFoundException({ code: "session_not_found" });
    return { revoked: done.length };
  }
}

const uuid = new ParseUUIDPipe({ version: undefined });
const uploads = Throttle({ default: { limit: 20, ttl: 60_000 } });

@Controller("account")
export class AccountController {
  constructor(private readonly svc: AccountService) {}

  @Get() @UseGuards(AuthGuard) get(@Auth() a: AuthContext) { return this.svc.get(a); }
  @Patch() @HttpCode(204) @Tenant()
  update(@Ctx() c: TenantCtx, @Body(new ZodPipe(accountSchema)) b: AccountInput) { return this.svc.update(c, b); }
  @Patch("preferences") @UseGuards(AuthGuard)
  preferences(@Auth() a: AuthContext, @Body(new ZodPipe(preferencesSchema)) b: PreferencesInput) { return this.svc.preferences(a, b); }

  @Get("avatar") @UseGuards(AuthGuard)
  async avatar(@Auth() a: AuthContext, @Res({ passthrough: true }) res: Response) { return sendImage(res, await this.svc.avatar(a.identityId)); }
  @Post("avatar") @HttpCode(200) @uploads @UseGuards(AuthGuard)
  setAvatar(@Auth() a: AuthContext, @Req() req: Request, @Headers("x-file-type") type: string | undefined) { return this.svc.setAvatar(a, readUpload(req, type).data); }
  @Delete("avatar") @HttpCode(204) @UseGuards(AuthGuard)
  removeAvatar(@Auth() a: AuthContext) { return this.svc.removeAvatar(a); }

  @Get("sessions") @UseGuards(AuthGuard) sessions(@Auth() a: AuthContext) { return this.svc.sessions(a); }
  @Post("sessions/revoke-others") @HttpCode(200) @UseGuards(AuthGuard) revokeOthers(@Auth() a: AuthContext) { return this.svc.revoke(a, null); }
  @Delete("sessions/:id") @HttpCode(200) @UseGuards(AuthGuard) revoke(@Auth() a: AuthContext, @Param("id", uuid) id: string) { return this.svc.revoke(a, id); }
}

@Module({ imports: [AuthModule, DeskModule], controllers: [AccountController], providers: [AccountService, TenantGuard] })
export class AccountModule {}
