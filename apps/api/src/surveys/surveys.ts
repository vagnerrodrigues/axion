import { and, desc, eq, gt, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import {
  clientContacts, clientOrgs, emailOutbox, identities, memberships, notificationSettings, surveys, tickets, type Tx,
} from "@axion/db";
import { AuditService } from "../audit/audit.service.js";
import { hashToken, newSessionToken } from "../auth/tokens.js";
import { mailConfig } from "../mail/mail.config.js";
import { hideToken, tenantLocale } from "../mail/queue.js";

/** Pesquisas de satisfação (CSAT, 1 a 5, por chamado) e de recomendação (NPS, 0 a 10, periódica). ADR-049. */

const DAY = 86_400_000;
const audit = new AuditService();

export const SETTINGS_DEFAULTS = {
  disabledEvents: [] as string[], csatEnabled: true, csatOn: "resolved" as "closed" | "resolved", csatExpiryDays: 14,
  npsEnabled: false, npsEveryDays: 90, minIntervalDays: 7,
};
export type Settings = typeof SETTINGS_DEFAULTS;

export async function settingsOf(tx: Tx, tenantId: string): Promise<Settings> {
  const [s] = await tx.select().from(notificationSettings).where(eq(notificationSettings.tenantId, tenantId));
  if (!s) return SETTINGS_DEFAULTS;
  const { tenantId: _t, updatedAt: _u, ...rest } = s;
  return rest;
}

interface Recipient { contactId: string | null; identityId: string | null; email: string | null; name: string; clientOrgId: string | null; locale: string }

/** O cliente por trás de um chamado ou contato: com conta no portal, ou só o e-mail. Gente da equipe nunca é pesquisada. */
async function recipient(tx: Tx, tenantId: string, contactId: string | null, requesterId: string | null): Promise<Recipient | null> {
  const [c] = contactId
    ? await tx.select().from(clientContacts).where(and(eq(clientContacts.tenantId, tenantId), eq(clientContacts.id, contactId)))
    : [];
  if (c && c.status !== "active") return null;
  const account = c ? c.identityId : requesterId;
  const [m] = account
    ? await tx.select({ role: memberships.role, email: identities.email, name: identities.name, locale: identities.locale }).from(memberships)
      .innerJoin(identities, eq(identities.id, memberships.identityId))
      .where(and(eq(memberships.tenantId, tenantId), eq(memberships.identityId, account), isNull(memberships.deactivatedAt)))
    : [];
  if (m && m.role !== "requester") return null;
  if (!c && !m) return null;
  return {
    contactId: c?.id ?? null, identityId: m ? account! : null, email: m?.email ?? c?.email ?? null, name: m?.name ?? c!.name,
    clientOrgId: c?.clientOrgId ?? null, locale: m?.locale ?? c?.locale ?? (await tenantLocale(tx, tenantId)),
  };
}

const samePerson = (r: Recipient): SQL => or(
  r.contactId ? eq(surveys.contactId, r.contactId) : undefined,
  r.identityId ? eq(surveys.identityId, r.identityId) : undefined,
)!;

/** Uma pessoa não recebe dois e-mails de pesquisa dentro do intervalo mínimo; a pesquisa continua no portal. */
async function recentlyAsked(tx: Tx, tenantId: string, r: Recipient, days: number) {
  if (!days) return false;
  const [x] = await tx.select({ id: surveys.id }).from(surveys)
    .where(and(eq(surveys.tenantId, tenantId), samePerson(r), gt(surveys.emailedAt, new Date(Date.now() - days * DAY)))).limit(1);
  return !!x;
}

async function create(tx: Tx, tenantId: string, r: Recipient, s: Settings,
  about: { kind: "csat" | "nps"; ticketId?: string; ticketNumber?: number; subject?: string; technicianId?: string | null; clientOrgId?: string | null }) {
  const token = newSessionToken();
  const off = s.disabledEvents.includes(about.kind === "csat" ? "survey_csat" : "survey_nps");
  const send = !!mailConfig() && !!r.email && !off
    // A de satisfação é sobre este chamado e sai na hora; o intervalo mínimo vale só para a de recomendação.
    && (about.kind === "csat" || !(await recentlyAsked(tx, tenantId, r, s.minIntervalDays)));
  const [row] = await tx.insert(surveys).values({
    tenantId, kind: about.kind, ticketId: about.ticketId ?? null, contactId: r.contactId, identityId: r.identityId,
    clientOrgId: about.clientOrgId ?? r.clientOrgId, technicianId: about.technicianId ?? null, tokenHash: hashToken(token),
    expiresAt: new Date(Date.now() + s.csatExpiryDays * DAY), emailedAt: send ? new Date() : null,
  }).onConflictDoNothing().returning({ id: surveys.id });
  if (!row) return null;
  if (send) await tx.insert(emailOutbox).values({
    tenantId, ...(r.identityId ? { identityId: r.identityId } : { toEmail: r.email!, toName: r.name.slice(0, 200), toLocale: r.locale }),
    kind: "survey", data: { surveyId: row.id, token: hideToken(token), ticketNumber: about.ticketNumber, subject: about.subject },
  });
  await audit.record(tx, { tenantId, actorType: "system", actorId: null, action: "survey.created", targetType: "survey", targetId: row.id,
    metadata: { kind: about.kind, ticketId: about.ticketId, emailed: send } });
  return { id: row.id, emailed: send };
}

interface Ticket { id: string; number: number; subject: string; status: string; contactId: string | null; requesterIdentityId: string | null; clientOrgId: string | null; assigneeId: string | null }

/** Chamado concluído: cria a pesquisa de satisfação, uma vez por chamado. Mesma transação da troca de status. */
export async function onTicketStatus(tx: Tx, tenantId: string, t: Ticket) {
  if (t.status !== "closed" && t.status !== "resolved") return;
  const s = await settingsOf(tx, tenantId);
  if (!s.csatEnabled || (s.csatOn === "closed" && t.status !== "closed")) return;
  const r = await recipient(tx, tenantId, t.contactId, t.requesterIdentityId);
  if (!r) return;
  await create(tx, tenantId, r, s, { kind: "csat", ticketId: t.id, ticketNumber: t.number, subject: t.subject, technicianId: t.assigneeId, clientOrgId: t.clientOrgId });
}

/**
 * NPS por cliente: pessoas ativas com e-mail ou portal, uma vez por período (`manual` ignora o período,
 * mas nunca abre uma segunda enquanto a anterior está em aberto). Devolve quantas foram criadas.
 */
export async function sendNps(tx: Tx, tenantId: string, filter: { clientOrgId?: string; manual?: boolean } = {}, limit = 100) {
  const s = await settingsOf(tx, tenantId);
  const since = new Date(Date.now() - s.npsEveryDays * DAY);
  const contacts = await tx.select({ id: clientContacts.id, identityId: clientContacts.identityId }).from(clientContacts)
    .innerJoin(clientOrgs, eq(clientOrgs.id, clientContacts.clientOrgId))
    .where(and(
      eq(clientContacts.tenantId, tenantId), eq(clientContacts.status, "active"), eq(clientOrgs.status, "active"),
      filter.clientOrgId ? eq(clientContacts.clientOrgId, filter.clientOrgId) : undefined,
      mailConfig() ? or(isNotNull(clientContacts.email), isNotNull(clientContacts.identityId)) : isNotNull(clientContacts.identityId),
      sql`NOT EXISTS (SELECT 1 FROM surveys s WHERE s.tenant_id = ${tenantId} AND s.contact_id = ${clientContacts.id} AND s.kind = 'nps'
        AND ((s.answered_at IS NULL AND s.expires_at > now()) ${filter.manual ? sql`` : sql`OR s.created_at > ${since.toISOString()}::timestamptz`}))`,
    )).orderBy(clientContacts.createdAt).limit(limit);
  let created = 0;
  for (const c of contacts) {
    const r = await recipient(tx, tenantId, c.id, null);
    if (!r || (!r.identityId && !(mailConfig() && r.email))) continue;
    // Disparo automático espera o intervalo mínimo em vez de criar uma pesquisa que ninguém veria.
    if (!r.identityId && (await recentlyAsked(tx, tenantId, r, s.minIntervalDays))) continue;
    if (await create(tx, tenantId, r, s, { kind: "nps" })) created++;
  }
  return created;
}

// ---------- Resposta ----------

export type SurveyRow = typeof surveys.$inferSelect;
export const validScore = (kind: "csat" | "nps", score: number) => (kind === "csat" ? score >= 1 && score <= 5 : score >= 0 && score <= 10);

/** Grava a resposta uma única vez. Devolve false se outra requisição respondeu antes. */
export async function saveAnswer(tx: Tx, s: SurveyRow, score: number, comment: string | null, via: "link" | "portal", actorId: string | null, ip: string | null) {
  const [done] = await tx.update(surveys).set({ score, comment, answeredVia: via, answeredAt: new Date() })
    .where(and(eq(surveys.tenantId, s.tenantId), eq(surveys.id, s.id), isNull(surveys.answeredAt))).returning({ id: surveys.id });
  if (!done) return false;
  // O painel da equipe lê a nota direto do chamado.
  if (s.kind === "csat" && s.ticketId) await tx.update(tickets).set({ csatScore: score, csatComment: comment }).where(eq(tickets.id, s.ticketId));
  await audit.record(tx, { tenantId: s.tenantId, actorType: actorId ? "user" : "system", actorId, action: "survey.answered", targetType: "survey", targetId: s.id,
    metadata: { kind: s.kind, score, via, contactId: s.contactId ?? undefined, ticketId: s.ticketId ?? undefined }, ip });
  return true;
}

// ---------- Consultas (tela de satisfação e painéis) ----------

export interface SurveyFilter { kind?: "csat" | "nps"; ticketId?: string; clientOrgId?: string; technicianId?: string; from?: Date; to?: Date }

const where = (tenantId: string, f: SurveyFilter) => and(
  eq(surveys.tenantId, tenantId),
  f.kind ? eq(surveys.kind, f.kind) : undefined,
  f.ticketId ? eq(surveys.ticketId, f.ticketId) : undefined,
  f.clientOrgId ? eq(surveys.clientOrgId, f.clientOrgId) : undefined,
  f.technicianId ? eq(surveys.technicianId, f.technicianId) : undefined,
  f.from ? sql`coalesce(${surveys.answeredAt}, ${surveys.createdAt}) >= ${f.from.toISOString()}::timestamptz` : undefined,
  f.to ? sql`coalesce(${surveys.answeredAt}, ${surveys.createdAt}) < ${f.to.toISOString()}::timestamptz` : undefined,
);

export function listSurveys(tx: Tx, tenantId: string, f: SurveyFilter, limit = 100) {
  return tx.select({
    id: surveys.id, kind: surveys.kind, score: surveys.score, comment: surveys.comment, createdAt: surveys.createdAt, emailedAt: surveys.emailedAt,
    answeredAt: surveys.answeredAt, answeredVia: surveys.answeredVia, expiresAt: surveys.expiresAt,
    ticketId: surveys.ticketId, ticketNumber: tickets.number, ticketSubject: tickets.subject,
    clientOrgId: surveys.clientOrgId, clientName: clientOrgs.name, contactName: clientContacts.name,
    technicianId: surveys.technicianId, technicianName: identities.name,
  }).from(surveys)
    .leftJoin(tickets, eq(tickets.id, surveys.ticketId))
    .leftJoin(clientOrgs, eq(clientOrgs.id, surveys.clientOrgId))
    .leftJoin(clientContacts, eq(clientContacts.id, surveys.contactId))
    .leftJoin(identities, eq(identities.id, surveys.technicianId))
    .where(where(tenantId, f)).orderBy(desc(sql`coalesce(${surveys.answeredAt}, ${surveys.createdAt})`)).limit(limit);
}

interface Line { kind: "csat" | "nps"; key: string | null; name: string | null; sent: number; answered: number; total: number; high: number; low: number }
const pct = (n: number, of: number) => (of ? Math.round((n / of) * 1000) / 10 : null);

/** CSAT: satisfeitos = notas 4 e 5. NPS: % de 9 e 10 menos % de 0 a 6. */
function score(rows: Line[]) {
  const sum = (kind: "csat" | "nps") => rows.filter((r) => r.kind === kind).reduce(
    (a, r) => ({ sent: a.sent + r.sent, answered: a.answered + r.answered, total: a.total + r.total, high: a.high + r.high, low: a.low + r.low }),
    { sent: 0, answered: 0, total: 0, high: 0, low: 0 });
  const c = sum("csat"), n = sum("nps");
  return {
    csat: { surveys: c.sent, answered: c.answered, responseRate: pct(c.answered, c.sent), average: c.answered ? Math.round((c.total / c.answered) * 100) / 100 : null, satisfied: pct(c.high, c.answered) },
    nps: { surveys: n.sent, answered: n.answered, responseRate: pct(n.answered, n.sent), promoters: n.high, detractors: n.low, passives: n.answered - n.high - n.low,
      score: n.answered ? Math.round(((n.high - n.low) / n.answered) * 100) : null },
  };
}

export async function surveySummary(tx: Tx, tenantId: string, f: SurveyFilter) {
  const group = async (key: SQL, name: SQL) => (await tx.execute(sql`
    SELECT ${surveys.kind} AS kind, ${key} AS key, ${name} AS name, count(*)::int AS sent, count(${surveys.score})::int AS answered,
           coalesce(sum(${surveys.score}), 0)::int AS total,
           (count(*) FILTER (WHERE ${surveys.score} >= CASE ${surveys.kind} WHEN 'csat' THEN 4 ELSE 9 END))::int AS high,
           (count(*) FILTER (WHERE ${surveys.score} <= CASE ${surveys.kind} WHEN 'csat' THEN 2 ELSE 6 END))::int AS low
    FROM ${surveys}
    LEFT JOIN ${clientOrgs} ON ${clientOrgs.id} = ${surveys.clientOrgId}
    LEFT JOIN ${identities} ON ${identities.id} = ${surveys.technicianId}
    WHERE ${where(tenantId, f)}
    GROUP BY 1, 2, 3`)) as unknown as Line[];
  const breakdown = (rows: Line[]) => [...new Set(rows.map((r) => r.key))].filter((k): k is string => !!k)
    .map((key) => ({ id: key, name: rows.find((r) => r.key === key)!.name, ...score(rows.filter((r) => r.key === key)) }))
    .sort((a, b) => (b.csat.answered + b.nps.answered) - (a.csat.answered + a.nps.answered));
  const byClient = await group(sql`${surveys.clientOrgId}`, sql`${clientOrgs.name}`);
  const byTechnician = await group(sql`${surveys.technicianId}`, sql`${identities.name}`);
  return { ...score(byClient), byClient: breakdown(byClient), byTechnician: breakdown(byTechnician) };
}
