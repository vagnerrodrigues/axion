import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import nodemailer, { type Transporter } from "nodemailer";
import {
  clientContacts, emailOutbox, identities, invitations, memberships, notificationSettings, signDocuments, signSigners, surveys, tenants, withContext, type Db, type Tx,
} from "@axion/db";
import { hashToken } from "../auth/tokens.js";
import { InjectDb } from "../db/db.module.js";
import { AttachmentStore } from "../desk/attachment-store.js";
import { compose, templateFor } from "./compose.js";
import { mailConfig } from "./mail.config.js";
import { mailLocale, WORDS, type MailEvent, type MailLocale } from "./mail.templates.js";
import { showToken } from "./queue.js";

interface Claimed { id: string; tenant_id: string; identity_id: string | null; attempts: number }
type Item = typeof emailOutbox.$inferSelect;
type Data = Record<string, string | number | boolean | undefined>;
interface Ready {
  to: { name: string; address: string }; event: MailEvent; locale: MailLocale; vars: Record<string, string>[]; many?: string; custom?: boolean;
  /** Arquivo do armazenamento que segue em anexo. */
  attach?: { key: string; fileName: string };
}

const POLL_MS = 10_000;
const MAX_ATTEMPTS = 6;
/** Avisos da mesma pessoa que viram um e-mail só; o resto sai um a um. */
const family = (kind: string, id: string) =>
  kind === "mention" || kind === "ticket_new" ? kind : kind.startsWith("portal.") ? kind : `one:${id}`;

/** Envia a fila de e-mails dentro do processo da API. MAIL_WORKER=off desliga neste processo. */
@Injectable()
export class MailWorker implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger("Mail");
  private timer?: NodeJS.Timeout;
  private stopped = false;
  private transport?: Transporter;
  constructor(@InjectDb() private readonly db: Db, private readonly store: AttachmentStore) {}

  onApplicationBootstrap() {
    if (!mailConfig()) { this.log.log("e-mail desligado: defina SMTP_HOST e MAIL_FROM para ligar"); return; }
    if (process.env.MAIL_WORKER !== "off") this.schedule();
  }
  onApplicationShutdown() { this.stopped = true; clearTimeout(this.timer); this.transport?.close(); }

  private schedule() {
    if (this.stopped) return;
    this.timer = setTimeout(async () => {
      try { await this.runOnce(); } catch (e) { this.log.warn(`fila de e-mail: ${(e as Error).message}`); }
      this.schedule();
    }, POLL_MS);
    this.timer.unref();
  }

  /** Envia na hora, fora da fila (teste de template). */
  async sendNow(to: { name: string; address: string }, message: { subject: string; text: string; html: string }) {
    const config = mailConfig();
    if (!config) return false;
    this.transport ??= nodemailer.createTransport(config.transport);
    await this.transport.sendMail({ from: config.from, to, ...message });
    return true;
  }

  /** Um ciclo da fila. Devolve quantos e-mails saíram. */
  async runOnce(): Promise<number> {
    const config = mailConfig();
    if (!config) return 0;
    const rows = (await withContext(this.db, {}, (tx) => tx.execute(sql`SELECT * FROM email_outbox_claim(${config.groupSeconds}::int, 20)`))) as unknown as Claimed[];
    if (!rows.length) return 0;
    this.transport ??= nodemailer.createTransport(config.transport);
    let sent = 0;
    for (const tenantId of new Set(rows.map((r) => r.tenant_id))) {
      const claimed = rows.filter((r) => r.tenant_id === tenantId);
      const items = await withContext(this.db, { tenantId }, (tx) =>
        tx.select().from(emailOutbox).where(inArray(emailOutbox.id, claimed.map((r) => r.id))).orderBy(emailOutbox.createdAt));
      const groups = new Map<string, Item[]>();
      for (const i of items) {
        const key = `${i.identityId ?? i.id}|${family(i.kind, i.id)}`;
        groups.set(key, [...(groups.get(key) ?? []), i]);
      }
      for (const group of groups.values()) sent += await this.deliver(tenantId, group, Math.max(...claimed.map((r) => r.attempts)));
    }
    return sent;
  }

  private async deliver(tenantId: string, group: Item[], attempts: number): Promise<number> {
    const config = mailConfig()!;
    const ids = group.map((i) => i.id);
    // Depois do resultado final o segredo do link sai da linha.
    const finish = (set: Partial<typeof emailOutbox.$inferInsert>) =>
      withContext(this.db, { tenantId }, (tx) => tx.update(emailOutbox)
        .set(set.status === "pending" ? set : { ...set, data: sql`${emailOutbox.data} - 'token'` as never }).where(inArray(emailOutbox.id, ids)));
    try {
      // Confere na hora do envio: quem perdeu o acesso no meio do caminho não recebe.
      const ready = await this.prepare(tenantId, group);
      if (!ready) { await finish({ status: "skipped" }); return 0; }
      const tpl = await withContext(this.db, { tenantId }, (tx) => templateFor(tx, tenantId, ready.event, ready.locale, ready.custom !== false));
      const attachments = ready.attach ? [{ filename: ready.attach.fileName, content: await this.store.get(ready.attach.key), contentType: "application/pdf" }] : undefined;
      await this.transport!.sendMail({ from: config.from, to: ready.to, attachments, ...compose(tpl, ready.vars, ready.many) });
      await finish({ status: "sent", sentAt: new Date(), lastError: null });
      return 1;
    } catch (e) {
      const error = (e as Error).message.slice(0, 500);
      this.log.warn(`envio falhou (tentativa ${attempts}): ${error}`);
      // Espera 1, 4, 9, 16 e 25 minutos; depois desiste.
      await finish(attempts >= MAX_ATTEMPTS ? { status: "failed", lastError: error }
        : { status: "pending", lastError: error, runAfter: new Date(Date.now() + attempts ** 2 * 60_000) });
      return 0;
    }
  }

  /** Destinatário e variáveis de um grupo; null quando o e-mail deixou de fazer sentido. */
  private async prepare(tenantId: string, group: Item[]): Promise<Ready | null> {
    const config = mailConfig()!;
    const first = group[0]!;
    const data = first.data as Data;
    const kind = first.kind;
    const base = config.baseUrl;
    return withContext(this.db, { tenantId }, async (tx: Tx) => {
      const [org] = await tx.select({ name: tenants.name, timezone: tenants.timezone }).from(tenants).where(eq(tenants.id, tenantId));
      const [settings] = await tx.select({ off: notificationSettings.disabledEvents }).from(notificationSettings).where(eq(notificationSettings.tenantId, tenantId));
      const organization = org?.name ?? "AXION";
      const date = (iso: unknown, locale: string) => new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short", timeZone: org?.timezone }).format(new Date(String(iso)));
      const off = (e: MailEvent) => !!settings?.off.includes(e);

      const member = first.identityId
        ? (await tx.select({ email: identities.email, name: identities.name, locale: identities.locale, role: memberships.role }).from(memberships)
          .innerJoin(identities, eq(identities.id, memberships.identityId))
          .where(and(eq(memberships.tenantId, tenantId), eq(memberships.identityId, first.identityId), isNull(memberships.deactivatedAt))))[0]
        : undefined;
      const staff = !!member && member.role !== "requester";
      const person = member ? { to: { name: member.name, address: member.email }, locale: mailLocale(member.locale) } : null;
      const external = first.toEmail ? { to: { name: first.toName ?? "", address: first.toEmail }, locale: mailLocale(first.toLocale) } : null;

      if (kind === "invitation") {
        const [inv] = await tx.select({ acceptedAt: invitations.acceptedAt, revokedAt: invitations.revokedAt, expiresAt: invitations.expiresAt })
          .from(invitations).where(and(eq(invitations.tenantId, tenantId), eq(invitations.id, String(data.invitationId))));
        if (!external || !inv || inv.acceptedAt || inv.revokedAt || inv.expiresAt < new Date() || !data.token) return null;
        const { locale } = external;
        return { ...external, event: "invitation" as const, vars: [{
          organization, email: external.to.address, role: (WORDS[locale].role as Record<string, string>)[String(data.role)] ?? String(data.role),
          link: `${base}/${locale}/invite#${showToken(String(data.token))}`, expires: date(data.expiresAt, locale),
        }] };
      }

      if (kind === "password_reset") {
        if (!person || !data.token) return null;
        const token = showToken(String(data.token));
        const [live] = (await tx.execute(sql`SELECT password_reset_peek(${hashToken(token)}) AS email`)) as unknown as { email: string | null }[];
        if (!live?.email) return null;
        // Senha é da pessoa, não da organização: com mais de uma, ninguém personaliza este texto.
        const mine = await withContext(this.db, { identityId: first.identityId! }, (t) =>
          t.select({ id: memberships.tenantId }).from(memberships).where(and(eq(memberships.identityId, first.identityId!), isNull(memberships.deactivatedAt))));
        return { ...person, event: "password_reset" as const, custom: mine.length === 1, vars: [{
          name: person.to.name, organization, link: `${base}/${person.locale}/reset#${token}`, expires: date(data.expiresAt, person.locale),
        }] };
      }

      if (kind === "mention") {
        if (!person || !staff || off("mention")) return null;
        const w = WORDS[person.locale];
        return { ...person, event: "mention" as const, many: w.many.mention(group.length), vars: group.map((i) => {
          const d = i.data as Data;
          return { name: person.to.name, organization, actor: String(d.actor), where: d.internal ? w.internal : w.reply, number: String(d.ticketNumber),
            subject: String(d.subject), excerpt: String(d.excerpt ?? ""), link: `${base}/${person.locale}/tickets/${d.ticketId}` };
        }) };
      }

      if (kind === "ticket_new") {
        if (!person || !staff || off("ticket_new_team")) return null;
        const w = WORDS[person.locale];
        return { ...person, event: "ticket_new_team" as const, many: w.many.team(group.length), vars: group.map((i) => {
          const d = i.data as Data;
          return { name: person.to.name, organization, number: String(d.ticketNumber), subject: String(d.subject), client: String(d.client ?? ""),
            priority: (w.priority as Record<string, string>)[String(d.priority)] ?? "", excerpt: String(d.excerpt ?? ""), link: `${base}/${person.locale}/tickets/${d.ticketId}` };
        }) };
      }

      if (kind.startsWith("portal.") || kind.startsWith("contact.")) {
        const portal = kind.startsWith("portal.");
        const who = portal ? (member?.role === "requester" ? person : null) : external;
        const event = `ticket_${kind.slice(kind.indexOf(".") + 1)}` as MailEvent;
        if (!who || off(event)) return null;
        if (!portal) {
          const [c] = await tx.select({ status: clientContacts.status }).from(clientContacts)
            .where(and(eq(clientContacts.tenantId, tenantId), eq(clientContacts.id, String(data.contactId))));
          if (c?.status !== "active") return null;
        }
        const w = WORDS[who.locale];
        return { ...who, event, many: w.many.portal(group.length), vars: group.map((i) => {
          const d = i.data as Data;
          return { name: who.to.name, organization, number: String(d.ticketNumber), subject: String(d.subject), excerpt: String(d.excerpt ?? ""),
            status: (w.status as Record<string, string>)[String(d.status ?? "")] ?? "", link: portal ? `${base}/${who.locale}/portal/tickets/${d.ticketId}` : "" };
        }) };
      }

      if (kind === "survey") {
        const [s] = await tx.select().from(surveys).where(and(eq(surveys.tenantId, tenantId), eq(surveys.id, String(data.surveyId))));
        const who = first.identityId ? person : external;
        if (!who || !s || s.answeredAt || s.expiresAt < new Date() || !data.token) return null;
        const event: MailEvent = s.kind === "csat" ? "survey_csat" : "survey_nps";
        if (off(event)) return null;
        return { ...who, event, vars: [{
          name: who.to.name, organization, number: String(data.ticketNumber ?? ""), subject: String(data.subject ?? ""),
          link: `${base}/${who.locale}/survey#${showToken(String(data.token))}`, expires: date(s.expiresAt.toISOString(), who.locale),
        }] };
      }
      if (kind === "sign_invite" || kind === "sign_done") {
        const [d] = await tx.select().from(signDocuments).where(and(eq(signDocuments.tenantId, tenantId), eq(signDocuments.id, String(data.documentId))));
        if (!external || !d) return null;
        const { locale } = external;
        const vars = { name: external.to.name, organization, title: d.title };
        if (kind === "sign_done") {
          if (d.status !== "completed" || !d.signedKey || off("sign_done")) return null;
          return { ...external, event: "sign_done" as const, vars: [vars], attach: { key: d.signedKey, fileName: d.fileName.replace(/(\.pdf)?$/i, "-assinado.pdf") } };
        }
        const [s] = await tx.select({ status: signSigners.status, hash: signSigners.tokenHash }).from(signSigners)
          .where(and(eq(signSigners.tenantId, tenantId), eq(signSigners.id, String(data.signerId))));
        const token = data.token ? showToken(String(data.token)) : "";
        // Link trocado, já assinado ou documento encerrado: o convite antigo não sai.
        if (d.status !== "pending" || s?.status !== "pending" || s.hash !== hashToken(token)) return null;
        return { ...external, event: "sign_invite" as const, vars: [{
          ...vars, sender: String(data.sender || organization), message: d.message ?? "", link: `${base}/${locale}/sign#${token}`,
          expires: d.deadlineAt ? date(d.deadlineAt.toISOString(), locale) : "",
        }] };
      }
      return null;
    });
  }
}
