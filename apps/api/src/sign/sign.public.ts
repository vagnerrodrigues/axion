import { createHash, randomInt, randomUUID } from "node:crypto";
import {
  BadRequestException, ConflictException, ForbiddenException, GoneException, HttpException, Injectable, NotFoundException, ServiceUnavailableException,
} from "@nestjs/common";
import { and, eq, sql } from "drizzle-orm";
import { identities, memberships, signDocuments, signSigners, tenants, withContext, type Db, type Tx } from "@axion/db";
import { AuditService } from "../audit/audit.service.js";
import { hashToken } from "../auth/tokens.js";
import { InjectDb } from "../db/db.module.js";
import { AttachmentStore } from "../desk/attachment-store.js";
import { compose, templateFor } from "../mail/compose.js";
import { mailConfig } from "../mail/mail.config.js";
import { mailLocale } from "../mail/mail.templates.js";
import { MailWorker } from "../mail/mail.worker.js";
import { tenantLocale } from "../mail/queue.js";
import { addEvent, trail } from "./sign.events.js";
import { buildSigned } from "./sign.pdf.js";
import type { Sign } from "./sign.schemas.js";
import { invite, lockDocument, queueSignMail, signersOf, statusOf, turnOf } from "./sign.service.js";

export interface Who { ip: string | null; userAgent: string | null }
type Doc = typeof signDocuments.$inferSelect;
type Signer = typeof signSigners.$inferSelect;

const CODE_TTL = 10 * 60_000;
const CODE_WAIT = 60_000;
const MAX_TRIES = 5;
const codeHash = (signerId: string, code: string) => createHash("sha256").update(`${signerId}:${code}`).digest("hex");
const PNG = "data:image/png;base64,";
const webBase = () => (process.env.WEB_ORIGIN ?? "http://localhost:3000").replace(/\/+$/, "");

@Injectable()
export class SignPublicService {
  constructor(@InjectDb() private readonly db: Db, private readonly audit: AuditService, private readonly store: AttachmentStore, private readonly mail: MailWorker) {}

  /** Todo acesso público parte do segredo do link (função SECURITY DEFINER): sem ele não há organização nem documento. */
  private async open<T>(token: string, fn: (tx: Tx, d: Doc, s: Signer) => Promise<T>) {
    const [found] = (await withContext(this.db, {}, (tx) => tx.execute(
      sql`SELECT * FROM sign_by_token(${hashToken(token)})`))) as unknown as { signer_id: string; document_id: string; tenant_id: string }[];
    if (!found) throw new NotFoundException({ code: "link_not_found" });
    return withContext(this.db, { tenantId: found.tenant_id }, async (tx) => {
      const d = await lockDocument(tx, found.tenant_id, found.document_id);
      const [s] = await tx.select().from(signSigners).where(and(eq(signSigners.tenantId, found.tenant_id), eq(signSigners.id, found.signer_id)));
      if (!d || !s) throw new NotFoundException({ code: "link_not_found" });
      return fn(tx, d, s);
    });
  }

  private set(tx: Tx, s: Signer, values: Partial<typeof signSigners.$inferInsert>) {
    return tx.update(signSigners).set(values).where(and(eq(signSigners.tenantId, s.tenantId), eq(signSigners.id, s.id)));
  }
  private record(tx: Tx, d: Doc, s: Signer, action: string, who: Who, metadata?: Record<string, unknown>) {
    return this.audit.record(tx, {
      tenantId: d.tenantId, actorType: "system", actorId: null, action, targetType: "sign_document", targetId: d.id,
      metadata: { signer: s.email, ...metadata }, ip: who.ip,
    });
  }

  view(token: string, who: Who) {
    return this.open(token, async (tx, d, s) => {
      const signers = await signersOf(tx, d.tenantId, d.id);
      const [org] = await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, d.tenantId));
      if (!s.viewedAt && d.status === "pending") {
        await this.set(tx, s, { viewedAt: new Date() });
        await addEvent(tx, d.tenantId, d.id, { signerId: s.id, type: "viewed", ...who });
      }
      const status = statusOf(d);
      return {
        organization: org!.name, title: d.title, message: d.message, fileName: d.fileName, status,
        refusable: d.refusable, requireCode: d.requireCode, deadlineAt: d.deadlineAt, verifyCode: d.verifyCode,
        signer: { name: s.name, email: s.email, action: s.action, status: s.status },
        turn: status === "pending" && turnOf(d, signers).has(s.id),
        others: signers.filter((o) => o.id !== s.id).map((o) => ({ name: o.name, action: o.action, status: o.status })),
      };
    });
  }

  /** Antes de assinar, o original; depois de concluído, a versão com o registro. */
  async file(token: string) {
    const f = await this.open(token, async (_tx, d) => {
      if (d.status === "cancelled") throw new GoneException({ code: "cancelled" });
      return d.signedKey ? { key: d.signedKey, fileName: d.fileName.replace(/(\.pdf)?$/i, "-assinado.pdf") } : { key: d.storageKey, fileName: d.fileName };
    });
    return { fileName: f.fileName, data: await this.store.get(f.key) };
  }

  private ensureTurn(d: Doc, s: Signer, signers: Signer[]) {
    if (statusOf(d) === "expired") throw new GoneException({ code: "expired" });
    if (d.status !== "pending") throw new ConflictException({ code: "not_pending" });
    if (s.status !== "pending") throw new ConflictException({ code: "already_done" });
    if (!turnOf(d, signers).has(s.id)) throw new ForbiddenException({ code: "not_your_turn" });
  }

  async sendCode(token: string, who: Who) {
    if (!mailConfig()) throw new ServiceUnavailableException({ code: "email_off" });
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const message = await this.open(token, async (tx, d, s) => {
      this.ensureTurn(d, s, await signersOf(tx, d.tenantId, d.id));
      if (s.codeSentAt && Date.now() - s.codeSentAt.getTime() < CODE_WAIT) throw new HttpException({ code: "code_too_soon" }, 429);
      await this.set(tx, s, { codeHash: codeHash(s.id, code), codeExpiresAt: new Date(Date.now() + CODE_TTL), codeSentAt: new Date(), codeAttempts: 0 });
      await addEvent(tx, d.tenantId, d.id, { signerId: s.id, type: "code_sent", ...who });
      const [org] = await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, d.tenantId));
      const locale = mailLocale(await tenantLocale(tx, d.tenantId));
      const tpl = await templateFor(tx, d.tenantId, "sign_code", locale);
      return { to: { name: s.name, address: s.email }, ...compose(tpl, [{ name: s.name, organization: org!.name, title: d.title, code }]) };
    });
    // Fora da fila: a pessoa está com a tela aberta esperando o código.
    const { to, ...m } = message;
    await this.mail.sendNow(to, m);
    return { ok: true };
  }

  async sign(token: string, b: Sign, who: Who) {
    const result = await this.open(token, async (tx, d, s) => {
      const signers = await signersOf(tx, d.tenantId, d.id);
      this.ensureTurn(d, s, signers);
      if (s.action !== "approve") {
        const ok = b.signatureType && b.signatureData && (b.signatureType === "typed" ? b.signatureData.trim().length <= 200 : b.signatureData.startsWith(PNG));
        if (!ok) throw new BadRequestException({ code: "signature_required" });
      }
      let verified = false;
      if (d.requireCode) {
        if (!b.code || !s.codeHash || !s.codeExpiresAt || s.codeExpiresAt < new Date() || s.codeAttempts >= MAX_TRIES) throw new BadRequestException({ code: "code_required" });
        if (codeHash(s.id, b.code) !== s.codeHash) {
          // Sem exceção aqui dentro: a transação precisa gravar a tentativa.
          await this.set(tx, s, { codeAttempts: s.codeAttempts + 1 });
          return "wrong_code" as const;
        }
        verified = true;
      }
      const now = new Date();
      const signature = s.action === "approve" ? { signatureType: null, signatureData: null } : { signatureType: b.signatureType!, signatureData: b.signatureData!.trim() };
      await this.set(tx, s, {
        status: "signed", signedAt: now, signedName: b.name, taxId: b.taxId || null, ...signature, ip: who.ip, userAgent: who.userAgent?.slice(0, 400) ?? null,
        codeHash: null, emailVerifiedAt: verified ? now : null,
      });
      await addEvent(tx, d.tenantId, d.id, {
        signerId: s.id, type: "signed", ...who,
        data: {
          name: b.name, taxId: b.taxId || null, action: s.action, emailVerified: verified, sha256: d.sha256,
          signature: signature.signatureData ? createHash("sha256").update(signature.signatureData).digest("hex") : null,
        },
      });
      await this.record(tx, d, s, "sign.signed", who);
      const after = await signersOf(tx, d.tenantId, d.id);
      if (after.every((x) => x.status === "signed")) await this.complete(tx, d, after);
      else if (d.sequential) {
        const turn = turnOf(d, after);
        for (const next of after) if (turn.has(next.id) && !next.invitedAt) await invite(tx, d, next, "");
      }
      return "ok" as const;
    });
    if (result !== "ok") throw new BadRequestException({ code: result });
    return { ok: true };
  }

  private async complete(tx: Tx, d: Doc, signers: Signer[]) {
    const [org] = await tx.select({ name: tenants.name, locale: tenants.defaultLocale, timeZone: tenants.timezone }).from(tenants).where(eq(tenants.id, d.tenantId));
    const head = await addEvent(tx, d.tenantId, d.id, { type: "completed" });
    const t = await trail(tx, d.tenantId, d.id);
    if (!t.valid) throw new ConflictException({ code: "trail_broken" });
    const names = new Map(signers.map((s) => [s.id, s.name]));
    const locale = mailLocale(org!.locale);
    const pdf = await buildSigned(await this.store.get(d.storageKey), {
      locale, timeZone: org!.timeZone, organization: org!.name, title: d.title, fileName: d.fileName, sha256: d.sha256, chain: head,
      verifyCode: d.verifyCode, verifyUrl: `${webBase()}/${locale}/verify`,
      signers: signers.map((s) => ({
        name: s.signedName ?? s.name, email: s.email, action: s.action, signedAt: s.signedAt!, taxId: s.taxId, ip: s.ip, userAgent: s.userAgent,
        emailVerified: !!s.emailVerifiedAt, signatureType: s.signatureType, signatureData: s.signatureData,
      })),
      events: t.rows.map((e) => ({ type: e.type, at: e.createdAt, who: e.signerId ? names.get(e.signerId) ?? null : null, ip: e.ip })),
    });
    const key = `${d.tenantId}/sign/${randomUUID()}.pdf`;
    const sha256 = await this.store.put(key, pdf);
    await tx.update(signDocuments).set({ status: "completed", signedKey: key, signedSha256: sha256, completedAt: new Date() })
      .where(and(eq(signDocuments.tenantId, d.tenantId), eq(signDocuments.id, d.id)));
    const [creator] = d.createdBy
      ? await tx.select({ email: identities.email, name: identities.name }).from(memberships).innerJoin(identities, eq(identities.id, memberships.identityId))
        .where(and(eq(memberships.tenantId, d.tenantId), eq(memberships.identityId, d.createdBy)))
      : [];
    const to = new Map([...(creator ? [creator] : []), ...signers].map((p) => [p.email.toLowerCase(), p]));
    for (const p of to.values()) await queueSignMail(tx, d.tenantId, "sign_done", p, { documentId: d.id });
    await this.audit.record(tx, { tenantId: d.tenantId, actorType: "system", actorId: null, action: "sign.completed", targetType: "sign_document", targetId: d.id, metadata: { sha256 } });
  }

  refuse(token: string, reason: string, who: Who) {
    return this.open(token, async (tx, d, s) => {
      this.ensureTurn(d, s, await signersOf(tx, d.tenantId, d.id));
      if (!d.refusable) throw new ForbiddenException({ code: "not_refusable" });
      await this.set(tx, s, { status: "refused", refusedAt: new Date(), refuseReason: reason || null, ip: who.ip, userAgent: who.userAgent?.slice(0, 400) ?? null });
      await tx.update(signDocuments).set({ status: "refused" }).where(and(eq(signDocuments.tenantId, d.tenantId), eq(signDocuments.id, d.id)));
      await addEvent(tx, d.tenantId, d.id, { signerId: s.id, type: "refused", ...who, data: { reason } });
      await this.record(tx, d, s, "sign.refused", who, { reason });
      return { ok: true };
    });
  }

  /** Conferência pública pelo código impresso no documento. Não entrega o arquivo nem e-mails. */
  async verify(code: string) {
    const [found] = (await withContext(this.db, {}, (tx) => tx.execute(sql`SELECT * FROM sign_by_code(${code.toUpperCase()})`))) as unknown as { document_id: string; tenant_id: string }[];
    if (!found) throw new NotFoundException({ code: "code_not_found" });
    return withContext(this.db, { tenantId: found.tenant_id }, async (tx) => {
      const [d] = await tx.select().from(signDocuments).where(and(eq(signDocuments.tenantId, found.tenant_id), eq(signDocuments.id, found.document_id)));
      const [org] = await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, found.tenant_id));
      const signers = await signersOf(tx, found.tenant_id, found.document_id);
      const t = await trail(tx, found.tenant_id, found.document_id);
      return {
        organization: org!.name, title: d!.title, status: statusOf(d!), completedAt: d!.completedAt, sha256: d!.sha256, signedSha256: d!.signedSha256,
        trailValid: t.valid, signers: signers.map((s) => ({ name: s.signedName ?? s.name, action: s.action, status: s.status, signedAt: s.signedAt })),
      };
    });
  }
}
