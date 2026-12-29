import {
  BadRequestException, Body, Controller, Delete, Get, HttpCode, Injectable, Module, NotFoundException, Param, Post, Put, Query,
  ServiceUnavailableException,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { identities, notificationSettings, notificationTemplates, tenants, withContext, type Db, type Tx } from "@axion/db";
import { AuditService } from "../audit/audit.service.js";
import { AuthModule } from "../auth/auth.module.js";
import { Ctx, Tenant, TenantGuard, type TenantCtx } from "../common/tenant.guard.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { InjectDb } from "../db/db.module.js";
import { DeskModule } from "../desk/desk.module.js";
import { settingsOf, type Settings } from "../surveys/surveys.js";
import { compose } from "./compose.js";
import { mailConfig } from "./mail.config.js";
import { CATALOG, DEFAULTS, MAIL_EVENTS, mailLocale, variablesIn, WORDS, type MailEvent, type MailLocale } from "./mail.templates.js";
import { MailWorker } from "./mail.worker.js";

const toggles = [...MAIL_EVENTS.filter((e) => CATALOG[e].optional), "contact_email" as const];
const settingsSchema = z.object({
  disabledEvents: z.array(z.enum(toggles as [string, ...string[]])).max(20),
  csatEnabled: z.boolean(), csatOn: z.enum(["closed", "resolved"]), csatExpiryDays: z.number().int().min(1).max(90),
  npsEnabled: z.boolean(), npsEveryDays: z.number().int().min(30).max(365), minIntervalDays: z.number().int().min(0).max(90),
});
const templateSchema = z.object({ subject: z.string().trim().min(1).max(200), body: z.string().trim().min(1).max(5000) });
type Template = z.infer<typeof templateSchema>;

function eventOf(value: string): MailEvent {
  if (!MAIL_EVENTS.includes(value as MailEvent)) throw new NotFoundException({ code: "not_found" });
  return value as MailEvent;
}
function localeOf(value: string): MailLocale {
  const l = mailLocale(value);
  if (l !== value) throw new NotFoundException({ code: "not_found" });
  return l;
}
/** Variável que não existe sairia em branco para o destinatário, e sem o link alguns e-mails não servem. */
function check(event: MailEvent, t: Template) {
  const { variables, required } = CATALOG[event];
  const unknown = [...new Set(variablesIn(`${t.subject}\n${t.body}`))].filter((v) => !variables.includes(v));
  if (unknown.length) throw new BadRequestException({ code: "unknown_variable", variables: unknown });
  const missing = required.filter((v) => !variablesIn(t.body).includes(v));
  if (missing.length) throw new BadRequestException({ code: "missing_variable", variables: missing });
}

/** Dados de exemplo para pré-visualizar e testar um template. */
function sample(locale: MailLocale, organization: string, name: string) {
  const w = WORDS[locale];
  const base = mailConfig()?.baseUrl ?? (process.env.WEB_ORIGIN || "http://localhost:3000").replace(/\/+$/, "");
  const subject = locale === "en" ? "Error issuing an invoice" : locale === "es" ? "Error al emitir una factura" : "Erro ao emitir nota fiscal";
  return {
    organization, name, code: "123456", sender: "Ana", title: locale === "en" ? "Service agreement" : locale === "es" ? "Contrato de servicios" : "Contrato de serviços", message: "", actor: "Ana", email: "pessoa@exemplo.com", role: w.role.requester, where: w.reply, number: "1042", subject,
    client: "ACME", priority: w.priority.high, status: w.status.resolved, excerpt: subject, link: `${base}/${locale}/exemplo`,
    expires: new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" }).format(new Date(Date.now() + 86_400_000)),
  };
}

@Injectable()
export class MailSettingsService {
  constructor(@InjectDb() private readonly db: Db, private readonly audit: AuditService, private readonly worker: MailWorker) {}

  private tx<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>) {
    return withContext(this.db, { tenantId: ctx.tenantId, identityId: ctx.identityId }, fn);
  }
  private log(tx: Tx, ctx: TenantCtx, action: string, targetType: string, metadata?: Record<string, unknown>) {
    return this.audit.record(tx, { tenantId: ctx.tenantId, actorType: "user", actorId: ctx.identityId, action, targetType, targetId: ctx.tenantId, metadata, ip: ctx.ip });
  }

  settings(ctx: TenantCtx) {
    return this.tx(ctx, async (tx) => ({ ...(await settingsOf(tx, ctx.tenantId)), emailEnabled: !!mailConfig(), toggles }));
  }
  save(ctx: TenantCtx, input: Settings) {
    return this.tx(ctx, async (tx) => {
      const values = { ...input, updatedAt: new Date() };
      await tx.insert(notificationSettings).values({ tenantId: ctx.tenantId, ...values })
        .onConflictDoUpdate({ target: notificationSettings.tenantId, set: values });
      await this.log(tx, ctx, "email.settings_updated", "tenant", { ...input });
      return { ...input, emailEnabled: !!mailConfig(), toggles };
    });
  }

  templates(ctx: TenantCtx, locale: MailLocale) {
    return this.tx(ctx, async (tx) => {
      const own = await tx.select().from(notificationTemplates).where(and(eq(notificationTemplates.tenantId, ctx.tenantId), eq(notificationTemplates.locale, locale)));
      return {
        items: MAIL_EVENTS.map((event) => {
          const custom = own.find((o) => o.event === event);
          const { subject, body } = custom ?? DEFAULTS[locale][event];
          return { event, subject, body, custom: !!custom, ...CATALOG[event] };
        }),
      };
    });
  }

  put(ctx: TenantCtx, event: MailEvent, locale: MailLocale, t: Template) {
    check(event, t);
    return this.tx(ctx, async (tx) => {
      const values = { ...t, updatedBy: ctx.identityId, updatedAt: new Date() };
      await tx.insert(notificationTemplates).values({ tenantId: ctx.tenantId, event, locale, ...values })
        .onConflictDoUpdate({ target: [notificationTemplates.tenantId, notificationTemplates.event, notificationTemplates.locale], set: values });
      await this.log(tx, ctx, "email.template_updated", "notification_template", { event, locale });
      return { event, locale, ...t, custom: true };
    });
  }

  restore(ctx: TenantCtx, event: MailEvent, locale: MailLocale) {
    return this.tx(ctx, async (tx) => {
      await tx.delete(notificationTemplates).where(and(eq(notificationTemplates.tenantId, ctx.tenantId), eq(notificationTemplates.event, event), eq(notificationTemplates.locale, locale)));
      await this.log(tx, ctx, "email.template_restored", "notification_template", { event, locale });
      const { subject, body } = DEFAULTS[locale][event];
      return { event, locale, subject, body, custom: false };
    });
  }

  private async render(ctx: TenantCtx, event: MailEvent, locale: MailLocale, t: Template) {
    check(event, t);
    const { organization, me } = await this.tx(ctx, async (tx) => ({
      organization: (await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, ctx.tenantId)))[0]!.name,
      me: (await tx.select({ name: identities.name, email: identities.email }).from(identities).where(eq(identities.id, ctx.identityId)))[0]!,
    }));
    return { me, message: compose({ ...t, action: DEFAULTS[locale][event].action }, [sample(locale, organization, me.name)]) };
  }
  async preview(ctx: TenantCtx, event: MailEvent, locale: MailLocale, t: Template) {
    return (await this.render(ctx, event, locale, t)).message;
  }
  /** Só para o próprio endereço de quem está editando. */
  async test(ctx: TenantCtx, event: MailEvent, locale: MailLocale, t: Template) {
    if (!mailConfig()) throw new ServiceUnavailableException({ code: "email_disabled" });
    const { me, message } = await this.render(ctx, event, locale, t);
    try {
      await this.worker.sendNow({ name: me.name, address: me.email }, message);
    } catch {
      throw new ServiceUnavailableException({ code: "email_failed" });
    }
    return { to: me.email };
  }
}

@Controller("email")
@Tenant("admin")
export class MailSettingsController {
  constructor(private readonly svc: MailSettingsService) {}
  @Get("settings") settings(@Ctx() c: TenantCtx) { return this.svc.settings(c); }
  @Put("settings") save(@Ctx() c: TenantCtx, @Body(new ZodPipe(settingsSchema)) b: Settings) { return this.svc.save(c, b); }
  @Get("templates") templates(@Ctx() c: TenantCtx, @Query("locale") locale = "pt-BR") { return this.svc.templates(c, localeOf(locale)); }
  @Put("templates/:event/:locale")
  put(@Ctx() c: TenantCtx, @Param("event") e: string, @Param("locale") l: string, @Body(new ZodPipe(templateSchema)) b: Template) { return this.svc.put(c, eventOf(e), localeOf(l), b); }
  @Delete("templates/:event/:locale")
  restore(@Ctx() c: TenantCtx, @Param("event") e: string, @Param("locale") l: string) { return this.svc.restore(c, eventOf(e), localeOf(l)); }
  @Post("templates/:event/:locale/preview") @HttpCode(200)
  preview(@Ctx() c: TenantCtx, @Param("event") e: string, @Param("locale") l: string, @Body(new ZodPipe(templateSchema)) b: Template) { return this.svc.preview(c, eventOf(e), localeOf(l), b); }
  @Post("templates/:event/:locale/test") @HttpCode(200) @Throttle({ default: { ttl: 60_000, limit: 5 } })
  test(@Ctx() c: TenantCtx, @Param("event") e: string, @Param("locale") l: string, @Body(new ZodPipe(templateSchema)) b: Template) { return this.svc.test(c, eventOf(e), localeOf(l), b); }
}

@Module({ imports: [AuthModule, DeskModule], controllers: [MailSettingsController], providers: [MailSettingsService, TenantGuard] })
export class MailSettingsModule {}
