import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import nodemailer, { type Transporter } from "nodemailer";
import { emailOutbox, identities, memberships, withContext, type Db } from "@axion/db";
import { InjectDb } from "../db/db.module.js";
import { mailConfig } from "./mail.config.js";
import { mentionEmail, requesterEmail, type MentionData, type RequesterData } from "./mail.templates.js";

interface Claimed { id: string; tenant_id: string; identity_id: string; attempts: number }
const POLL_MS = 10_000;
const MAX_ATTEMPTS = 6;

/** Envia a fila de e-mails dentro do processo da API. MAIL_WORKER=off desliga neste processo. */
@Injectable()
export class MailWorker implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger("Mail");
  private timer?: NodeJS.Timeout;
  private stopped = false;
  private transport?: Transporter;
  constructor(@InjectDb() private readonly db: Db) {}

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

  /** Um ciclo: um e-mail por pessoa, juntando as citações pendentes dela. Devolve quantos e-mails saíram. */
  async runOnce(): Promise<number> {
    const config = mailConfig();
    if (!config) return 0;
    const rows = (await withContext(this.db, {}, (tx) => tx.execute(sql`SELECT * FROM email_outbox_claim(${config.groupSeconds}::int, 20)`))) as unknown as Claimed[];
    const groups = new Map<string, Claimed[]>();
    for (const r of rows) groups.set(`${r.tenant_id}:${r.identity_id}`, [...(groups.get(`${r.tenant_id}:${r.identity_id}`) ?? []), r]);
    this.transport ??= nodemailer.createTransport(config.transport);
    let sent = 0;
    for (const group of groups.values()) {
      const { tenant_id: tenantId, identity_id: identityId } = group[0]!;
      const ids = group.map((r) => r.id);
      // Confere na hora do envio: quem perdeu o acesso no meio do caminho não recebe.
      const { to, items } = await withContext(this.db, { tenantId }, async (tx) => ({
        to: (await tx.select({ email: identities.email, name: identities.name, locale: identities.locale, role: memberships.role }).from(memberships)
          .innerJoin(identities, eq(identities.id, memberships.identityId))
          .where(and(eq(memberships.tenantId, tenantId), eq(memberships.identityId, identityId), isNull(memberships.deactivatedAt))))[0],
        items: await tx.select({ kind: emailOutbox.kind, data: emailOutbox.data }).from(emailOutbox).where(inArray(emailOutbox.id, ids)).orderBy(emailOutbox.createdAt),
      }));
      const finish = (set: Partial<typeof emailOutbox.$inferInsert>) =>
        withContext(this.db, { tenantId }, (tx) => tx.update(emailOutbox).set(set).where(inArray(emailOutbox.id, ids)));
      // Citação é só para a equipe; aviso do portal é só para o solicitante. Quem mudou de papel não recebe o do outro.
      const portal = to?.role === "requester";
      const wanted = items.filter((i) => i.kind.startsWith("portal.") === portal).map((i) => i.data);
      if (!to || !wanted.length) { await finish({ status: "skipped" }); continue; }
      try {
        await this.transport.sendMail({
          from: config.from, to: { name: to.name, address: to.email },
          ...(portal ? requesterEmail(to.locale, to.name, wanted as unknown as RequesterData[], config.baseUrl)
            : mentionEmail(to.locale, to.name, wanted as unknown as MentionData[], config.baseUrl)),
        });
        await finish({ status: "sent", sentAt: new Date(), lastError: null });
        sent++;
      } catch (e) {
        const attempts = Math.max(...group.map((r) => r.attempts));
        const error = (e as Error).message.slice(0, 500);
        this.log.warn(`envio falhou (tentativa ${attempts}): ${error}`);
        // Espera 1, 4, 9, 16 e 25 minutos; depois desiste.
        await finish(attempts >= MAX_ATTEMPTS ? { status: "failed", lastError: error }
          : { status: "pending", lastError: error, runAfter: new Date(Date.now() + attempts ** 2 * 60_000) });
      }
    }
    return sent;
  }
}
