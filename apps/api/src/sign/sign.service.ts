import { randomBytes, randomUUID } from "node:crypto";
import { BadRequestException, ConflictException, Injectable, NotFoundException, ServiceUnavailableException, UnsupportedMediaTypeException } from "@nestjs/common";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { clientOrgs, emailOutbox, identities, signDocuments, signSigners, tickets, withContext, type Db, type Tx } from "@axion/db";
import { AuditService } from "../audit/audit.service.js";
import { hashToken, newSessionToken } from "../auth/tokens.js";
import { withToken, type TenantCtx } from "../common/tenant.guard.js";
import { InjectDb } from "../db/db.module.js";
import { AttachmentStore } from "../desk/attachment-store.js";
import { mailConfig } from "../mail/mail.config.js";
import { hideToken, tenantLocale } from "../mail/queue.js";
import { addEvent, trail } from "./sign.events.js";
import { countPages } from "./sign.pdf.js";
import type { Send } from "./sign.schemas.js";

type Doc = typeof signDocuments.$inferSelect;
type Signer = typeof signSigners.$inferSelect;

/** Vencido não é um estado gravado: é um pendente cujo prazo passou. */
export const statusOf = (d: Pick<Doc, "status" | "deadlineAt">) =>
  d.status === "pending" && d.deadlineAt && d.deadlineAt < new Date() ? "expired" as const : d.status;

/** Quem pode assinar agora: com ordem, só o primeiro que falta. */
export const turnOf = (d: Pick<Doc, "sequential">, signers: Pick<Signer, "id" | "status" | "position">[]) => {
  const open = signers.filter((s) => s.status === "pending").sort((a, b) => a.position - b.position);
  return new Set((d.sequential ? open.slice(0, 1) : open).map((s) => s.id));
};

export async function queueSignMail(tx: Tx, tenantId: string, kind: "sign_invite" | "sign_done",
  to: { email: string; name: string }, data: Record<string, unknown>) {
  if (!mailConfig()) return false;
  await tx.insert(emailOutbox).values({ tenantId, toEmail: to.email, toName: to.name.slice(0, 200), toLocale: await tenantLocale(tx, tenantId), kind, data });
  return true;
}

/** Trava o documento: assinatura, trilha e conclusão acontecem uma de cada vez. */
export async function lockDocument(tx: Tx, tenantId: string, id: string) {
  const [d] = await tx.select().from(signDocuments).where(and(eq(signDocuments.tenantId, tenantId), eq(signDocuments.id, id))).for("update");
  return d;
}

export const signersOf = (tx: Tx, tenantId: string, documentId: string) =>
  tx.select().from(signSigners).where(and(eq(signSigners.tenantId, tenantId), eq(signSigners.documentId, documentId))).orderBy(asc(signSigners.position));

/** Gera um segredo novo para o signatário (o anterior para de valer) e enfileira o convite. */
export async function invite(tx: Tx, d: Doc, s: Signer, sender: string) {
  const token = newSessionToken();
  const emailed = await queueSignMail(tx, d.tenantId, "sign_invite", s, { documentId: d.id, signerId: s.id, token: hideToken(token), sender });
  await tx.update(signSigners).set({ tokenHash: hashToken(token), invitedAt: new Date() }).where(and(eq(signSigners.tenantId, d.tenantId), eq(signSigners.id, s.id)));
  return { token, emailed };
}

@Injectable()
export class SignService {
  constructor(@InjectDb() private readonly db: Db, private readonly audit: AuditService, private readonly store: AttachmentStore) {}

  private tx<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>) {
    return withContext(this.db, { tenantId: ctx.tenantId, identityId: ctx.identityId }, fn);
  }
  private record(tx: Tx, ctx: TenantCtx, action: string, id: string, metadata?: Record<string, unknown>) {
    return this.audit.record(tx, { tenantId: ctx.tenantId, actorType: "user", actorId: ctx.identityId, action, targetType: "sign_document", targetId: id, metadata: withToken(ctx, metadata), ip: ctx.ip });
  }
  /** Contrato e termo são sensíveis: gestor vê todos; o resto da equipe, só os que criou. */
  private visible(ctx: TenantCtx) {
    return and(eq(signDocuments.tenantId, ctx.tenantId), ["admin", "manager"].includes(ctx.role) ? undefined : eq(signDocuments.createdBy, ctx.identityId));
  }
  private async find(tx: Tx, ctx: TenantCtx, id: string, lock = false) {
    const q = tx.select().from(signDocuments).where(and(this.visible(ctx), eq(signDocuments.id, id)));
    const [d] = await (lock ? q.for("update") : q);
    if (!d) throw new NotFoundException({ code: "not_found" });
    return d;
  }

  async upload(ctx: TenantCtx, fileName: string, data: Buffer) {
    const pageCount = await countPages(data);
    if (!pageCount) throw new UnsupportedMediaTypeException({ code: "invalid_pdf" });
    const key = `${ctx.tenantId}/sign/${randomUUID()}.pdf`;
    const sha256 = await this.store.put(key, data);
    try {
      return await this.tx(ctx, async (tx) => {
        const [d] = await tx.insert(signDocuments).values({
          tenantId: ctx.tenantId, title: fileName.replace(/\.pdf$/i, "").slice(0, 200) || fileName, fileName, storageKey: key, sha256,
          sizeBytes: data.length, pageCount, createdBy: ctx.identityId, verifyCode: randomBytes(10).toString("hex").toUpperCase(),
        }).returning({ id: signDocuments.id });
        await addEvent(tx, ctx.tenantId, d!.id, { type: "created", ip: ctx.ip, data: { sha256 } });
        await this.record(tx, ctx, "sign.document_created", d!.id, { fileName, sha256 });
        return { id: d!.id };
      });
    } catch (e) {
      await this.store.remove(key);
      throw e;
    }
  }

  list(ctx: TenantCtx) {
    return this.tx(ctx, async (tx) => {
      const rows = await tx.select({
        d: signDocuments, clientName: clientOrgs.name,
        total: sql<number>`(SELECT count(*)::int FROM sign_signers s WHERE s.document_id = ${signDocuments}.id)`,
        signed: sql<number>`(SELECT count(*)::int FROM sign_signers s WHERE s.document_id = ${signDocuments}.id AND s.status = 'signed')`,
      }).from(signDocuments).leftJoin(clientOrgs, eq(clientOrgs.id, signDocuments.clientOrgId))
        .where(this.visible(ctx)).orderBy(desc(signDocuments.createdAt)).limit(200);
      return {
        mail: !!mailConfig(),
        items: rows.map(({ d, ...r }) => ({ id: d.id, title: d.title, status: statusOf(d), createdAt: d.createdAt, completedAt: d.completedAt, deadlineAt: d.deadlineAt, ...r })),
      };
    });
  }

  get(ctx: TenantCtx, id: string) {
    return this.tx(ctx, async (tx) => {
      const d = await this.find(tx, ctx, id);
      const signers = await signersOf(tx, ctx.tenantId, id);
      const t = await trail(tx, ctx.tenantId, id);
      const turn = turnOf(d, signers);
      const name = new Map(signers.map((s) => [s.id, s.name]));
      return {
        id: d.id, title: d.title, message: d.message, fileName: d.fileName, pageCount: d.pageCount, status: statusOf(d),
        sequential: d.sequential, refusable: d.refusable, requireCode: d.requireCode, deadlineAt: d.deadlineAt, clientOrgId: d.clientOrgId, ticketId: d.ticketId,
        createdAt: d.createdAt, sentAt: d.sentAt, completedAt: d.completedAt, sha256: d.sha256, signedSha256: d.signedSha256, verifyCode: d.verifyCode,
        mail: !!mailConfig(), trailValid: t.valid,
        signers: signers.map((s) => ({
          id: s.id, name: s.name, email: s.email, action: s.action, status: s.status, invitedAt: s.invitedAt, viewedAt: s.viewedAt,
          signedAt: s.signedAt, refusedAt: s.refusedAt, refuseReason: s.refuseReason, emailVerified: !!s.emailVerifiedAt,
          turn: d.status === "pending" && turn.has(s.id),
        })),
        events: t.rows.map((e) => ({ type: e.type, at: e.createdAt, who: e.signerId ? name.get(e.signerId) ?? null : null, ip: e.ip })),
      };
    });
  }

  async file(ctx: TenantCtx, id: string, version: "original" | "signed") {
    const f = await this.tx(ctx, async (tx) => {
      const d = await this.find(tx, ctx, id);
      const key = version === "signed" ? d.signedKey : d.storageKey;
      if (!key) throw new NotFoundException({ code: "not_found" });
      await this.record(tx, ctx, "sign.document_downloaded", id, { version });
      return { key, fileName: version === "signed" ? d.fileName.replace(/(\.pdf)?$/i, "-assinado.pdf") : d.fileName };
    });
    return { fileName: f.fileName, data: await this.store.get(f.key) };
  }

  send(ctx: TenantCtx, id: string, b: Send) {
    if (b.requireCode && !mailConfig()) throw new ServiceUnavailableException({ code: "email_off" });
    if (b.deadlineAt && b.deadlineAt < new Date()) throw new BadRequestException({ code: "deadline_in_past" });
    return this.tx(ctx, async (tx) => {
      const d = await this.find(tx, ctx, id, true);
      if (d.status !== "draft") throw new ConflictException({ code: "not_draft" });
      if (b.clientOrgId) {
        const [c] = await tx.select({ id: clientOrgs.id }).from(clientOrgs).where(and(eq(clientOrgs.tenantId, ctx.tenantId), eq(clientOrgs.id, b.clientOrgId)));
        if (!c) throw new BadRequestException({ code: "invalid_client" });
      }
      if (b.ticketId) {
        const [t] = await tx.select({ id: tickets.id }).from(tickets).where(and(eq(tickets.tenantId, ctx.tenantId), eq(tickets.id, b.ticketId)));
        if (!t) throw new BadRequestException({ code: "invalid_ticket" });
      }
      const [doc] = await tx.update(signDocuments).set({
        title: b.title, message: b.message || null, sequential: b.sequential, refusable: b.refusable, requireCode: b.requireCode,
        deadlineAt: b.deadlineAt ?? null, clientOrgId: b.clientOrgId ?? null, ticketId: b.ticketId ?? null, status: "pending", sentAt: new Date(),
      }).where(and(eq(signDocuments.tenantId, ctx.tenantId), eq(signDocuments.id, id))).returning();
      const signers = await tx.insert(signSigners).values(b.signers.map((s, i) => ({
        tenantId: ctx.tenantId, documentId: id, position: i + 1, ...s, tokenHash: hashToken(newSessionToken()),
      }))).returning();
      await addEvent(tx, ctx.tenantId, id, {
        type: "sent", ip: ctx.ip,
        data: { signers: b.signers, sequential: b.sequential, requireCode: b.requireCode, deadlineAt: b.deadlineAt?.toISOString() ?? null },
      });
      const sender = await this.senderName(tx, ctx.identityId);
      const turn = turnOf(doc!, signers);
      const links: { signerId: string; token: string; emailed: boolean }[] = [];
      for (const s of signers) if (turn.has(s.id)) links.push({ signerId: s.id, ...(await invite(tx, doc!, s, sender)) });
      await this.record(tx, ctx, "sign.document_sent", id, { signers: signers.map((s) => s.email) });
      return { links };
    });
  }

  private async senderName(tx: Tx, identityId: string) {
    const [i] = await tx.select({ name: identities.name }).from(identities).where(eq(identities.id, identityId));
    return i?.name ?? "";
  }

  /** Link novo para copiar ou lembrete por e-mail. O link anterior deixa de valer. */
  renew(ctx: TenantCtx, id: string, signerId: string) {
    return this.tx(ctx, async (tx) => {
      const d = await this.find(tx, ctx, id, true);
      if (statusOf(d) !== "pending") throw new ConflictException({ code: "not_pending" });
      const signers = await signersOf(tx, ctx.tenantId, id);
      const s = signers.find((x) => x.id === signerId);
      if (!s) throw new NotFoundException({ code: "not_found" });
      if (!turnOf(d, signers).has(s.id)) throw new ConflictException({ code: "not_their_turn" });
      const r = await invite(tx, d, s, await this.senderName(tx, ctx.identityId));
      await addEvent(tx, ctx.tenantId, id, { signerId, type: r.emailed ? "reminded" : "link_renewed", ip: ctx.ip });
      await this.record(tx, ctx, "sign.link_renewed", id, { signerId, emailed: r.emailed });
      return r;
    });
  }

  cancel(ctx: TenantCtx, id: string) {
    return this.tx(ctx, async (tx) => {
      const d = await this.find(tx, ctx, id, true);
      if (d.status !== "pending") throw new ConflictException({ code: "not_pending" });
      await tx.update(signDocuments).set({ status: "cancelled" }).where(and(eq(signDocuments.tenantId, ctx.tenantId), eq(signDocuments.id, id)));
      await addEvent(tx, ctx.tenantId, id, { type: "cancelled", ip: ctx.ip });
      await this.record(tx, ctx, "sign.document_cancelled", id);
      return { ok: true };
    });
  }

  async remove(ctx: TenantCtx, id: string) {
    const key = await this.tx(ctx, async (tx) => {
      const d = await this.find(tx, ctx, id, true);
      if (d.status !== "draft") throw new ConflictException({ code: "not_draft" });
      await tx.delete(signDocuments).where(and(eq(signDocuments.tenantId, ctx.tenantId), eq(signDocuments.id, id)));
      await this.record(tx, ctx, "sign.document_deleted", id, { fileName: d.fileName });
      return d.storageKey;
    });
    await this.store.remove(key);
  }

  clients(ctx: TenantCtx) {
    return this.tx(ctx, async (tx) => ({
      items: await tx.select({ id: clientOrgs.id, name: clientOrgs.name }).from(clientOrgs)
        .where(and(eq(clientOrgs.tenantId, ctx.tenantId), eq(clientOrgs.status, "active"))).orderBy(clientOrgs.name).limit(500),
    }));
  }
}
