import { sql } from "drizzle-orm";
import {
  bigint, boolean, char, customType, date, inet, integer, jsonb, numeric, pgEnum, pgTable, primaryKey,
  smallint, text, timestamp, unique, uuid,
} from "drizzle-orm/pg-core";

const citext = customType<{ data: string }>({ dataType: () => "citext" });
/** Coluna tsvector gerada pelo banco: só leitura. */
const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });
/** pgvector: number[] <-> '[1,2,3]'. */
const vector = customType<{ data: number[]; driverData: string; config: { dimensions: number } }>({
  dataType: (c) => `vector(${c?.dimensions ?? 1024})`,
  toDriver: (v) => `[${v.join(",")}]`,
  fromDriver: (v) => v.slice(1, -1).split(",").map(Number),
});
const ts = (name: string) => timestamp(name, { withTimezone: true }).notNull().defaultNow();
const tsNull = (name: string) => timestamp(name, { withTimezone: true });
/** numeric volta como string do driver: preserva precisão de dinheiro. */
const money = (name: string, precision = 12) => numeric(name, { precision, scale: 2 });

export const localeCode = pgEnum("locale_code", ["pt-BR", "en", "es"]);
export const memberRole = pgEnum("member_role", ["admin", "manager", "coordinator", "technician", "requester"]);
export const recordStatus = pgEnum("record_status", ["active", "inactive"]);
export const ticketType = pgEnum("ticket_type", ["incident", "service_request", "problem", "change", "question"]);
export const ticketStatus = pgEnum("ticket_status", [
  "new", "open", "pending_customer", "pending_vendor", "on_hold", "resolved", "closed", "cancelled",
]);
export const ticketPriority = pgEnum("ticket_priority", ["critical", "high", "medium", "low"]);
export const ticketChannel = pgEnum("ticket_channel", ["portal", "email", "phone", "chat", "whatsapp", "api", "monitoring", "agent"]);
export const messageVisibility = pgEnum("message_visibility", ["public", "internal"]);
export const contractType = pgEnum("contract_type", ["hours_bank", "fixed_fee", "time_and_materials", "support_plan"]);
export const contractStatus = pgEnum("contract_status", ["draft", "active", "suspended", "ended"]);
export const billingPeriod = pgEnum("billing_period", ["monthly", "quarterly", "yearly", "contract_total"]);
export const kbStatus = pgEnum("kb_status", ["draft", "published", "archived"]);
export const actorType = pgEnum("actor_type", ["user", "agent", "system", "contact"]);

export const identities = pgTable("identities", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: citext("email").notNull().unique(),
  name: text("name").notNull(),
  passwordHash: text("password_hash"),
  locale: localeCode("locale").notNull().default("pt-BR"),
  timezone: text("timezone").notNull().default("America/Sao_Paulo"),
  mfaSecret: text("mfa_secret"),
  mfaPendingSecret: text("mfa_pending_secret"),
  mustChangePassword: boolean("must_change_password").notNull().default(false),
  mfaEnabledAt: timestamp("mfa_enabled_at", { withTimezone: true }),
  mfaLastStep: bigint("mfa_last_step", { mode: "number" }),
  mfaRecoveryHashes: text("mfa_recovery_hashes").array().notNull().default(sql`'{}'::text[]`),
  avatarKey: text("avatar_key"),
  avatarUpdatedAt: timestamp("avatar_updated_at", { withTimezone: true }),
  theme: text("theme").$type<"dark" | "light" | "system">().notNull().default("dark"),
  assistantAvatar: text("assistant_avatar"),
  notifyPrefs: jsonb("notify_prefs").$type<Record<string, { portal?: boolean; email?: boolean }>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const tenants = pgTable("tenants", {
  id: uuid("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  defaultLocale: localeCode("default_locale").notNull().default("pt-BR"),
  timezone: text("timezone").notNull().default("America/Sao_Paulo"),
  currency: char("currency", { length: 3 }).notNull().default("BRL"),
  status: text("status").$type<"active" | "suspended">().notNull().default("active"),
  suspendedAt: timestamp("suspended_at", { withTimezone: true }),
  plan: text("plan").$type<"trial" | "starter" | "pro" | "enterprise">().notNull().default("trial"),
  trialEndsAt: timestamp("trial_ends_at", { withTimezone: true }),
  maxUsers: integer("max_users"),
  aiDailyRuns: integer("ai_daily_runs"),
  aiPortalDailyRuns: integer("ai_portal_daily_runs"),
  modules: jsonb("modules").$type<Record<string, boolean>>().notNull().default({}),
  aiTriageMode: text("ai_triage_mode").$type<"off" | "suggest" | "auto_category">().notNull().default("auto_category"),
  assistantName: text("assistant_name"),
  assistantAvatar: text("assistant_avatar"),
  voicePronunciations: jsonb("voice_pronunciations").$type<{ from: string; to: string }[]>().notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const memberships = pgTable("memberships", {
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
  identityId: uuid("identity_id").notNull().references(() => identities.id),
  role: memberRole("role").notNull(),
  deactivatedAt: timestamp("deactivated_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.tenantId, t.identityId] })]);

export const sessions = pgTable("sessions", {
  id: uuid("id").primaryKey().defaultRandom(),
  tokenHash: text("token_hash").notNull().unique(),
  identityId: uuid("identity_id").notNull().references(() => identities.id),
  tenantId: uuid("tenant_id").references(() => tenants.id),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  mfaPending: boolean("mfa_pending").notNull().default(false),
  supportGrantId: uuid("support_grant_id"),
  userAgent: text("user_agent"),
  ip: inet("ip"),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const clientOrgs = pgTable("client_orgs", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
  name: text("name").notNull(),
  domain: citext("domain"),
  legalName: text("legal_name"),
  taxId: text("tax_id"),
  status: recordStatus("status").notNull().default("active"),
  tier: text("tier"),
  externalRef: text("external_ref"),
  accountManagerId: uuid("account_manager_id"),
  notes: text("notes"),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
}, (t) => [unique().on(t.tenantId, t.domain)]);

export const auditEvents = pgTable("audit_events", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
  actorType: actorType("actor_type").notNull(),
  actorId: uuid("actor_id"),
  action: text("action").notNull(),
  targetType: text("target_type"),
  targetId: text("target_id"),
  metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  ip: inet("ip"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// ---------------------------------------------------------------------------
// Desk (migração 0002). O SQL em migrations/ é a fonte da verdade: FKs compostas,
// índices, RLS e triggers vivem lá. Aqui ficam só colunas e tipos para consulta.
// ---------------------------------------------------------------------------

export const clientContacts = pgTable("client_contacts", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  clientOrgId: uuid("client_org_id").notNull(),
  name: text("name").notNull(),
  email: citext("email"),
  phone: text("phone"),
  jobTitle: text("job_title"),
  isVip: boolean("is_vip").notNull().default(false),
  identityId: uuid("identity_id"),
  locale: localeCode("locale"),
  status: recordStatus("status").notNull().default("active"),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
});

export const teams = pgTable("teams", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  name: text("name").notNull(),
  description: text("description"),
  email: citext("email"),
  createdAt: ts("created_at"),
});

export const teamMembers = pgTable("team_members", {
  tenantId: uuid("tenant_id").notNull(),
  teamId: uuid("team_id").notNull(),
  identityId: uuid("identity_id").notNull(),
  isLead: boolean("is_lead").notNull().default(false),
  createdAt: ts("created_at"),
}, (t) => [primaryKey({ columns: [t.tenantId, t.teamId, t.identityId] })]);

export type WeeklyHours = Record<"mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun", [string, string][]>;

export const businessCalendars = pgTable("business_calendars", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  name: text("name").notNull(),
  timezone: text("timezone").notNull().default("America/Sao_Paulo"),
  hours: jsonb("hours").$type<WeeklyHours>().notNull(),
  createdAt: ts("created_at"),
});

export const calendarHolidays = pgTable("calendar_holidays", {
  tenantId: uuid("tenant_id").notNull(),
  calendarId: uuid("calendar_id").notNull(),
  day: date("day").notNull(),
  name: text("name").notNull(),
}, (t) => [primaryKey({ columns: [t.tenantId, t.calendarId, t.day] })]);

export const slaPolicies = pgTable("sla_policies", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  name: text("name").notNull(),
  calendarId: uuid("calendar_id"),
  isDefault: boolean("is_default").notNull().default(false),
  createdAt: ts("created_at"),
});

export const slaTargets = pgTable("sla_targets", {
  tenantId: uuid("tenant_id").notNull(),
  slaPolicyId: uuid("sla_policy_id").notNull(),
  priority: ticketPriority("priority").notNull(),
  firstResponseMinutes: integer("first_response_minutes").notNull(),
  resolutionMinutes: integer("resolution_minutes").notNull(),
}, (t) => [primaryKey({ columns: [t.tenantId, t.slaPolicyId, t.priority] })]);

export const contracts = pgTable("contracts", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  clientOrgId: uuid("client_org_id").notNull(),
  code: text("code").notNull(),
  name: text("name").notNull(),
  type: contractType("type").notNull(),
  status: contractStatus("status").notNull().default("draft"),
  startsOn: date("starts_on").notNull(),
  endsOn: date("ends_on"),
  slaPolicyId: uuid("sla_policy_id"),
  billingPeriod: billingPeriod("billing_period").notNull().default("monthly"),
  hoursIncluded: numeric("hours_included", { precision: 10, scale: 2 }),
  rolloverHours: boolean("rollover_hours").notNull().default(false),
  recurringFee: money("recurring_fee", 14),
  hourlyRate: money("hourly_rate"),
  overageRate: money("overage_rate"),
  currency: char("currency", { length: 3 }).notNull().default("BRL"),
  externalRef: text("external_ref"),
  notes: text("notes"),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
});

export const serviceCategories = pgTable("service_categories", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  parentId: uuid("parent_id"),
  name: text("name").notNull(),
  description: text("description"),
  defaultTeamId: uuid("default_team_id"),
  defaultPriority: ticketPriority("default_priority"),
  defaultType: ticketType("default_type"),
  status: recordStatus("status").notNull().default("active"),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: ts("created_at"),
});

/** Tipo do chamado como a organização chama. baseType é como o sistema o trata (ADR-033). */
export const ticketTypes = pgTable("ticket_types", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  name: text("name").notNull(),
  description: text("description"),
  baseType: ticketType("base_type").notNull(),
  portal: boolean("portal").notNull().default(true),
  status: recordStatus("status").notNull().default("active"),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: ts("created_at"),
});

export const ticketCounters = pgTable("ticket_counters", {
  tenantId: uuid("tenant_id").primaryKey(),
  lastNumber: bigint("last_number", { mode: "number" }).notNull().default(0),
});

export interface AiTriage {
  model: string;
  suggested: { categoryId?: string; priority?: string; teamId?: string; type?: string };
  confidence: number;
  applied: boolean;
  /** Categoria gravada pela IA na abertura, sem aprovação (confiança alta). */
  autoCategory?: boolean;
  at: string;
}

export const tickets = pgTable("tickets", {
  relatedTicketId: uuid("related_ticket_id"),
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  /** Atribuído pelo banco (contador por tenant). Não informe na inserção. */
  number: bigint("number", { mode: "number" }).notNull().default(0),
  type: ticketType("type").notNull().default("incident"),
  typeId: uuid("type_id"),
  status: ticketStatus("status").notNull().default("new"),
  priority: ticketPriority("priority").notNull().default("medium"),
  channel: ticketChannel("channel").notNull().default("portal"),
  subject: text("subject").notNull(),
  description: text("description"),
  clientOrgId: uuid("client_org_id"),
  contactId: uuid("contact_id"),
  requesterIdentityId: uuid("requester_identity_id"),
  assigneeId: uuid("assignee_id"),
  teamId: uuid("team_id"),
  categoryId: uuid("category_id"),
  contractId: uuid("contract_id"),
  slaPolicyId: uuid("sla_policy_id"),
  parentTicketId: uuid("parent_ticket_id"),
  firstResponseDueAt: tsNull("first_response_due_at"),
  resolutionDueAt: tsNull("resolution_due_at"),
  firstRespondedAt: tsNull("first_responded_at"),
  resolvedAt: tsNull("resolved_at"),
  closedAt: tsNull("closed_at"),
  slaPausedAt: tsNull("sla_paused_at"),
  slaPausedMinutes: integer("sla_paused_minutes").notNull().default(0),
  firstResponseBreached: boolean("first_response_breached").notNull().default(false),
  resolutionBreached: boolean("resolution_breached").notNull().default(false),
  csatScore: smallint("csat_score"),
  csatComment: text("csat_comment"),
  aiTriage: jsonb("ai_triage").$type<AiTriage>(),
  tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
  customFields: jsonb("custom_fields").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  catalogItemId: uuid("catalog_item_id"),
  /** none | pending | approved | rejected (requisição que exige aprovação). */
  approvalStatus: text("approval_status").$type<"none" | "pending" | "approved" | "rejected">().notNull().default("none"),
  externalRef: text("external_ref"),
  createdByType: actorType("created_by_type").notNull().default("user"),
  createdById: uuid("created_by_id"),
  version: integer("version").notNull().default(1),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
  search: tsvector("search").generatedAlwaysAs(sql`''`),
});

export const ticketMessages = pgTable("ticket_messages", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  ticketId: uuid("ticket_id").notNull(),
  visibility: messageVisibility("visibility").notNull().default("public"),
  authorType: actorType("author_type").notNull(),
  authorId: uuid("author_id"),
  body: text("body").notNull(),
  bodyFormat: text("body_format").$type<"markdown" | "html" | "text">().notNull().default("markdown"),
  channel: ticketChannel("channel"),
  externalRef: text("external_ref"),
  createdAt: ts("created_at"),
  editedAt: tsNull("edited_at"),
});

export const ticketAttachments = pgTable("ticket_attachments", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  ticketId: uuid("ticket_id").notNull(),
  messageId: uuid("message_id"),
  fileName: text("file_name").notNull(),
  contentType: text("content_type").notNull(),
  sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
  storageKey: text("storage_key").notNull(),
  sha256: char("sha256", { length: 64 }),
  uploadedByType: actorType("uploaded_by_type").notNull(),
  uploadedById: uuid("uploaded_by_id"),
  createdAt: ts("created_at"),
});

export const timeEntries = pgTable("time_entries", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  identityId: uuid("identity_id").notNull(),
  ticketId: uuid("ticket_id"),
  /** Mensagem que gerou o apontamento (no máximo um por mensagem). */
  messageId: uuid("message_id"),
  clientOrgId: uuid("client_org_id"),
  contractId: uuid("contract_id"),
  workDate: date("work_date").notNull(),
  minutes: integer("minutes").notNull(),
  billable: boolean("billable").notNull().default(true),
  description: text("description"),
  costRate: money("cost_rate"),
  billRate: money("bill_rate"),
  approvedBy: uuid("approved_by"),
  approvedAt: tsNull("approved_at"),
  invoicedAt: tsNull("invoiced_at"),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
});

/** Última leitura da conversa por pessoa (o portal marca ao abrir o chamado). */
export const ticketReads = pgTable("ticket_reads", {
  tenantId: uuid("tenant_id").notNull(),
  ticketId: uuid("ticket_id").notNull(),
  identityId: uuid("identity_id").notNull(),
  lastReadAt: ts("last_read_at"),
}, (t) => [primaryKey({ columns: [t.tenantId, t.ticketId, t.identityId] })]);

/** Trechos de tempo por status. Só o gatilho do banco escreve (0040). */
export const ticketStatusSpans = pgTable("ticket_status_spans", {
  id: uuid("id").primaryKey(),
  tenantId: uuid("tenant_id").notNull(),
  ticketId: uuid("ticket_id").notNull(),
  status: ticketStatus("status").notNull(),
  teamId: uuid("team_id"),
  assigneeId: uuid("assignee_id"),
  enteredAt: ts("entered_at"),
  leftAt: tsNull("left_at"),
  isEntry: boolean("is_entry").notNull(),
  estimated: boolean("estimated").notNull(),
});

export const kbArticles = pgTable("kb_articles", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  title: text("title").notNull(),
  /** Montado pela API a partir dos campos abaixo. É o que a busca indexa e a IA lê. */
  body: text("body").notNull(),
  symptom: text("symptom"),
  cause: text("cause"),
  solution: text("solution"),
  steps: text("steps"),
  notes: text("notes"),
  locale: localeCode("locale").notNull().default("pt-BR"),
  status: kbStatus("status").notNull().default("draft"),
  visibility: messageVisibility("visibility").notNull().default("internal"),
  categoryId: uuid("category_id"),
  clientOrgId: uuid("client_org_id"),
  authorId: uuid("author_id"),
  publishedAt: tsNull("published_at"),
  /** Depois desta data o artigo sai da busca da IA e do portal. */
  validUntil: date("valid_until"),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
  search: tsvector("search").generatedAlwaysAs(sql`''`),
});

export const kbChunks = pgTable("kb_chunks", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  articleId: uuid("article_id").notNull(),
  chunkIndex: integer("chunk_index").notNull(),
  content: text("content").notNull(),
  tokenCount: integer("token_count"),
  embedding: vector("embedding", { dimensions: 1024 }),
  embeddingModel: text("embedding_model"),
  createdAt: ts("created_at"),
});

/** Situação da indexação de cada artigo publicado (0020). Preenchida por gatilho em kb_articles. */
export const kbIndex = pgTable("kb_index", {
  tenantId: uuid("tenant_id").notNull(),
  articleId: uuid("article_id").notNull(),
  revision: uuid("revision").notNull().defaultRandom(),
  status: text("status").$type<"queued" | "running" | "indexed">().notNull().default("queued"),
  model: text("model"),
  attempts: integer("attempts").notNull().default(0),
  runAfter: ts("run_after"),
  error: text("error"),
  indexedAt: tsNull("indexed_at"),
}, (t) => [primaryKey({ columns: [t.tenantId, t.articleId] })]);

// ---- AI Core (0003) ----
export const aiRunStatus = pgEnum("ai_run_status", ["succeeded", "failed", "refused"]);
export const aiApprovalStatus = pgEnum("ai_approval_status", ["pending", "approved", "rejected", "expired"]);

export const aiRuns = pgTable("ai_runs", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  kind: text("kind").notNull(),
  targetType: text("target_type").notNull(),
  targetId: uuid("target_id").notNull(),
  provider: text("provider").notNull(),
  model: text("model").notNull(),
  promptVersion: text("prompt_version").notNull(),
  status: aiRunStatus("status").notNull(),
  output: jsonb("output"),
  error: text("error"),
  inputTokens: integer("input_tokens").notNull().default(0),
  outputTokens: integer("output_tokens").notNull().default(0),
  latencyMs: integer("latency_ms").notNull().default(0),
  requestedBy: uuid("requested_by"),
  createdAt: ts("created_at"),
});

export const aiApprovals = pgTable("ai_approvals", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  runId: uuid("run_id").notNull(),
  action: text("action").notNull(),
  targetType: text("target_type").notNull(),
  targetId: uuid("target_id").notNull(),
  payload: jsonb("payload").notNull(),
  status: aiApprovalStatus("status").notNull().default("pending"),
  decidedBy: uuid("decided_by"),
  decidedAt: tsNull("decided_at"),
  reason: text("reason"),
  /** O que a aprovação produziu (ex.: chamado aberto). */
  result: jsonb("result"),
  createdAt: ts("created_at"),
});

// ---- Assistente em linguagem natural (0018): conversa privada da pessoa (RLS por tenant + identidade) ----
export const aiMessageRole = pgEnum("ai_message_role", ["user", "assistant"]);
export const aiConversations = pgTable("ai_conversations", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  identityId: uuid("identity_id").notNull(),
  title: text("title").notNull(),
  /** Modo treinamento: o solicitante que o administrador está simulando (null = conversa normal). */
  trainingContactId: uuid("training_contact_id"),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
});
/** Contexto da IA da organização (um por organização). */
export const aiContext = pgTable("ai_context", {
  tenantId: uuid("tenant_id").primaryKey(),
  erp: text("erp").notNull().default(""),
  addons: text("addons").notNull().default(""),
  glossary: text("glossary").notNull().default(""),
  about: text("about").notNull().default(""),
  internal: text("internal").notNull().default(""),
  updatedBy: uuid("updated_by"),
  updatedAt: ts("updated_at"),
});
export const aiContextVersions = pgTable("ai_context_versions", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  data: jsonb("data").notNull(),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at"),
});
/** Chat de ensino da organização. `proposal` = o que a IA propôs guardar. */
export const aiTeachMessages = pgTable("ai_teach_messages", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  authorId: uuid("author_id"),
  role: text("role").$type<"user" | "assistant">().notNull(),
  content: text("content").notNull(),
  proposal: jsonb("proposal"),
  status: text("status").$type<"pending" | "saved" | "discarded">(),
  createdAt: ts("created_at"),
});
export const aiMessages = pgTable("ai_messages", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  conversationId: uuid("conversation_id").notNull(),
  identityId: uuid("identity_id").notNull(),
  role: aiMessageRole("role").notNull(),
  content: text("content").notNull(),
  meta: jsonb("meta").notNull().default({}),
  runId: uuid("run_id"),
  createdAt: ts("created_at"),
});

/** Avaliação de uma resposta da IA (0045): cópia da pergunta e da resposta que a pessoa resolveu mostrar. */
export const aiFeedback = pgTable("ai_feedback", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  identityId: uuid("identity_id").notNull(),
  messageId: uuid("message_id"),
  audience: text("audience").$type<"staff" | "portal">().notNull(),
  helped: boolean("helped").notNull(),
  correction: text("correction"),
  question: text("question").notNull(),
  answer: text("answer").notNull(),
  reviewedAt: tsNull("reviewed_at"),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
});
/** Orientações da organização, injetadas nas instruções do assistente (0045). */
export const aiGuidance = pgTable("ai_guidance", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  title: text("title").notNull(),
  content: text("content").notNull(),
  audience: text("audience").$type<"all" | "staff" | "portal">().notNull(),
  active: boolean("active").notNull().default(true),
  feedbackId: uuid("feedback_id"),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
});

/** Fila durável de trabalhos de IA (0019). Reserva entre organizações só pela função ai_jobs_claim. */
export const aiJobs = pgTable("ai_jobs", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  kind: text("kind").$type<"ticket_triage">().notNull(),
  ticketId: uuid("ticket_id").notNull(),
  status: text("status").$type<"queued" | "running" | "done" | "skipped" | "failed">().notNull().default("queued"),
  attempts: integer("attempts").notNull().default(0),
  runAfter: ts("run_after"),
  reason: text("reason"),
  createdAt: ts("created_at"),
  finishedAt: tsNull("finished_at"),
});

// ---- Equipe e administração (0004) ----
export const invitations = pgTable("invitations", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  email: citext("email").notNull(),
  role: memberRole("role").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  invitedBy: uuid("invited_by"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  acceptedAt: tsNull("accepted_at"),
  acceptedBy: uuid("accepted_by"),
  revokedAt: tsNull("revoked_at"),
  createdAt: ts("created_at"),
  /** Portal do cliente (0016): convite de solicitante ligado a uma pessoa. */
  contactId: uuid("contact_id"),
});

/** Operadores da plataforma (acima dos tenants). Mantida pelo migrate via PLATFORM_ADMIN_EMAILS. */
export const platformAdmins = pgTable("platform_admins", {
  identityId: uuid("identity_id").primaryKey().references(() => identities.id),
  role: text("role").$type<"owner" | "admin" | "support" | "viewer">().notNull().default("owner"),
  source: text("source").$type<"env" | "console">().notNull().default("env"),
  addedBy: uuid("added_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Autorização da organização para o suporte AXION entrar (somente leitura) até expires_at. */
export const supportAccessGrants = pgTable("support_access_grants", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  grantedBy: uuid("granted_by").notNull(),
  reason: text("reason"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  revokedBy: uuid("revoked_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Pedido de nova organização (cadastro público com aprovação). Global: ainda não há tenant. */
export const tenantRequests = pgTable("tenant_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  identityId: uuid("identity_id").notNull().references(() => identities.id),
  organizationName: text("organization_name").notNull(),
  locale: localeCode("locale").notNull().default("pt-BR"),
  status: text("status").$type<"pending" | "approved" | "rejected">().notNull().default("pending"),
  decidedBy: uuid("decided_by"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  createdTenantId: uuid("created_tenant_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Ações do operador fora de uma organização (append-only; só operadores leem). */
export const platformAuditEvents = pgTable("platform_audit_events", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  actorId: uuid("actor_id").references(() => identities.id),
  action: text("action").notNull(),
  targetType: text("target_type"),
  targetId: text("target_id"),
  metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
  ip: inet("ip"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Avisos da plataforma para todas as organizações (e a tela de login). */
export const platformAnnouncements = pgTable("platform_announcements", {
  id: uuid("id").primaryKey().defaultRandom(),
  kind: text("kind").$type<"info" | "warning" | "maintenance">().notNull(),
  message: jsonb("message").$type<Partial<Record<"pt-BR" | "en" | "es", string>>>().notNull(),
  startsAt: timestamp("starts_at", { withTimezone: true }).notNull().defaultNow(),
  endsAt: timestamp("ends_at", { withTimezone: true }),
  createdBy: uuid("created_by").references(() => identities.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  endedAt: timestamp("ended_at", { withTimezone: true }),
});

/** Custo/hora de cada pessoa (confidencial: só gestores). */
export const memberCosts = pgTable("member_costs", {
  tenantId: uuid("tenant_id").notNull(),
  identityId: uuid("identity_id").notNull(),
  hourlyCost: numeric("hourly_cost", { precision: 12, scale: 2 }).notNull(),
  updatedBy: uuid("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.tenantId, t.identityId] })]);

/** Créditos/débitos avulsos no banco de horas de um contrato. */
export const contractHourAdjustments = pgTable("contract_hour_adjustments", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  contractId: uuid("contract_id").notNull(),
  effectiveOn: date("effective_on").notNull(),
  hours: numeric("hours", { precision: 10, scale: 2 }).notNull(),
  reason: text("reason").notNull(),
  createdBy: uuid("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Período de contrato fechado (retrato para faturar); trava os apontamentos do período. */
export const contractPeriods = pgTable("contract_periods", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  contractId: uuid("contract_id").notNull(),
  periodStart: date("period_start").notNull(),
  periodEnd: date("period_end").notNull(),
  includedHours: numeric("included_hours", { precision: 10, scale: 2 }),
  carriedIn: numeric("carried_in", { precision: 10, scale: 2 }).notNull(),
  adjustmentHours: numeric("adjustment_hours", { precision: 10, scale: 2 }).notNull(),
  usedHours: numeric("used_hours", { precision: 10, scale: 2 }).notNull(),
  totalHours: numeric("total_hours", { precision: 10, scale: 2 }).notNull(),
  overageHours: numeric("overage_hours", { precision: 10, scale: 2 }).notNull(),
  carriedOut: numeric("carried_out", { precision: 10, scale: 2 }).notNull(),
  revenue: numeric("revenue", { precision: 14, scale: 2 }).notNull(),
  cost: numeric("cost", { precision: 14, scale: 2 }).notNull(),
  currency: char("currency", { length: 3 }).notNull(),
  closedBy: uuid("closed_by"),
  closedAt: timestamp("closed_at", { withTimezone: true }).notNull().defaultNow(),
});

// ---- ITSM (migração 0014) ----
export interface CatalogField {
  key: string; label: string; type: "text" | "textarea" | "number" | "date" | "select" | "checkbox"; required?: boolean; options?: string[];
}
type ApprovalState = "pending" | "approved" | "rejected";

export const catalogItems = pgTable("catalog_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  name: text("name").notNull(),
  description: text("description"),
  categoryId: uuid("category_id"),
  defaultPriority: ticketPriority("default_priority").notNull().default("medium"),
  defaultTeamId: uuid("default_team_id"),
  fields: jsonb("fields").$type<CatalogField[]>().notNull().default(sql`'[]'::jsonb`),
  requiresApproval: boolean("requires_approval").notNull().default(false),
  approverId: uuid("approver_id"),
  status: recordStatus("status").notNull().default("active"),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
});

export const ticketApprovals = pgTable("ticket_approvals", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  ticketId: uuid("ticket_id").notNull(),
  approverId: uuid("approver_id").notNull(),
  status: text("status").$type<ApprovalState>().notNull().default("pending"),
  comment: text("comment"),
  decidedAt: tsNull("decided_at"),
  createdAt: ts("created_at"),
});

export const problems = pgTable("problems", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  /** Atribuído pelo banco. */
  number: bigint("number", { mode: "number" }).notNull().default(0),
  title: text("title").notNull(),
  description: text("description"),
  status: text("status").$type<"open" | "investigating" | "known_error" | "resolved" | "closed">().notNull().default("open"),
  priority: ticketPriority("priority").notNull().default("medium"),
  ownerId: uuid("owner_id"),
  rootCause: text("root_cause"),
  workaround: text("workaround"),
  resolvedAt: tsNull("resolved_at"),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
});

export const problemTickets = pgTable("problem_tickets", {
  tenantId: uuid("tenant_id").notNull(),
  problemId: uuid("problem_id").notNull(),
  ticketId: uuid("ticket_id").notNull(),
  linkedBy: uuid("linked_by"),
  linkedAt: ts("linked_at"),
}, (t) => [primaryKey({ columns: [t.tenantId, t.problemId, t.ticketId] })]);

export const releases = pgTable("releases", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  number: bigint("number", { mode: "number" }).notNull().default(0),
  name: text("name").notNull(),
  version: text("version"),
  description: text("description"),
  status: text("status").$type<"planned" | "in_progress" | "released" | "cancelled">().notNull().default("planned"),
  plannedDate: date("planned_date"),
  releasedAt: tsNull("released_at"),
  ownerId: uuid("owner_id"),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
});

export type ChangeStatus = "draft" | "pending_approval" | "approved" | "rejected" | "scheduled" | "in_progress" | "completed" | "failed" | "cancelled";
export const changes = pgTable("changes", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  number: bigint("number", { mode: "number" }).notNull().default(0),
  title: text("title").notNull(),
  description: text("description"),
  type: text("type").$type<"standard" | "normal" | "emergency">().notNull().default("normal"),
  risk: text("risk").$type<"low" | "medium" | "high">().notNull().default("medium"),
  status: text("status").$type<ChangeStatus>().notNull().default("draft"),
  ownerId: uuid("owner_id"),
  clientOrgId: uuid("client_org_id"),
  problemId: uuid("problem_id"),
  releaseId: uuid("release_id"),
  plannedStart: tsNull("planned_start"),
  plannedEnd: tsNull("planned_end"),
  actualStart: tsNull("actual_start"),
  actualEnd: tsNull("actual_end"),
  implementationPlan: text("implementation_plan"),
  rollbackPlan: text("rollback_plan"),
  testPlan: text("test_plan"),
  closureNotes: text("closure_notes"),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
});

export const changeApprovals = pgTable("change_approvals", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  changeId: uuid("change_id").notNull(),
  approverId: uuid("approver_id").notNull(),
  status: text("status").$type<ApprovalState>().notNull().default("pending"),
  comment: text("comment"),
  decidedAt: tsNull("decided_at"),
  createdAt: ts("created_at"),
});

// ── AXION Ops / Observabilidade (migração 0015) ─────────────────────────────────────────────
export type SefazStatus = "green" | "yellow" | "red" | "unknown";

/** Coletas do portal de disponibilidade da NF-e (global; grava só ops_sefaz_record). */
export const opsSefazPolls = pgTable("ops_sefaz_polls", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  polledAt: ts("polled_at"),
  sourceCheckedAt: tsNull("source_checked_at"),
  ok: boolean("ok").notNull(),
  error: text("error"),
  durationMs: integer("duration_ms"),
  avgTimes: jsonb("avg_times").$type<Record<string, string>>().notNull().default({}),
});

/** Períodos contínuos de mesmo estado por autorizador e serviço. */
export const opsSefazPeriods = pgTable("ops_sefaz_periods", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  authorizer: text("authorizer").notNull(),
  service: text("service").notNull(),
  status: text("status").$type<SefazStatus>().notNull(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
  endedAt: tsNull("ended_at"),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),
});

/** Página pública de status da organização. */
export const opsStatusPages = pgTable("ops_status_pages", {
  tenantId: uuid("tenant_id").primaryKey(),
  slug: text("slug").notNull(),
  enabled: boolean("enabled").notNull().default(false),
  title: text("title"),
  ufs: text("ufs").array().notNull().default(sql`'{}'::text[]`),
  updatedBy: uuid("updated_by"),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
});

// ---- AXION Flow (0022) ----
export const notifications = pgTable("notifications", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  identityId: uuid("identity_id").notNull(),
  kind: text("kind").notNull(),
  title: text("title").notNull(),
  body: text("body"),
  link: text("link"),
  data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
  readAt: tsNull("read_at"),
  createdAt: ts("created_at"),
});

export const webhookEndpoints = pgTable("webhook_endpoints", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  name: text("name").notNull(),
  url: text("url").notNull(),
  secretSealed: text("secret_sealed").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  /** Eventos do Desk que este destino recebe sem precisar de fluxo. */
  events: text("events").array().$type<string[]>().notNull().default(sql`'{}'`),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
});

export const webhookDeliveries = pgTable("webhook_deliveries", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  endpointId: uuid("endpoint_id").notNull(),
  event: text("event").notNull(),
  ticketId: uuid("ticket_id"),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  status: text("status").$type<"queued" | "delivered" | "failed">().notNull().default("queued"),
  attempts: smallint("attempts").notNull().default(0),
  runAfter: tsNull("run_after").default(sql`now()`),
  responseStatus: integer("response_status"),
  error: text("error"),
  createdAt: ts("created_at"),
  finishedAt: tsNull("finished_at"),
});

/** Token de API: age em nome de quem criou, limitado aos escopos. */
export const apiTokens = pgTable("api_tokens", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  identityId: uuid("identity_id").notNull(),
  name: text("name").notNull(),
  hint: text("hint").notNull(),
  tokenHash: text("token_hash").notNull(),
  scopes: text("scopes").array().$type<string[]>().notNull(),
  expiresAt: tsNull("expires_at"),
  lastUsedAt: tsNull("last_used_at"),
  revokedAt: tsNull("revoked_at"),
  createdAt: ts("created_at"),
});

/** Endereço secreto que recebe o webhook de entrada de um fluxo. */
export const flowHooks = pgTable("flow_hooks", {
  flowId: uuid("flow_id").primaryKey(),
  tenantId: uuid("tenant_id").notNull(),
  tokenHash: text("token_hash").notNull(),
  hint: text("hint").notNull(),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at"),
  lastUsedAt: tsNull("last_used_at"),
});

/** Quem é de fora pode iniciar: pelo portal do cliente e/ou por um link público. */
export const flowAccess = pgTable("flow_access", {
  flowId: uuid("flow_id").primaryKey(),
  tenantId: uuid("tenant_id").notNull(),
  portal: boolean("portal").notNull().default(false),
  link: boolean("link").notNull().default(false),
  linkKey: text("link_key").notNull(),
  showSteps: boolean("show_steps").notNull().default(false),
  showMap: boolean("show_map").notNull().default(false),
  showPeople: boolean("show_people").notNull().default(false),
  showAnswers: boolean("show_answers").notNull().default(false),
  message: text("message"),
  updatedBy: uuid("updated_by"),
  updatedAt: ts("updated_at"),
});

export type FlowOrigin = "team" | "portal" | "link";
export type FlowStatus = "draft" | "active" | "paused" | "archived";
export const flows = pgTable("flows", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  name: text("name").notNull(),
  description: text("description"),
  kind: text("kind").$type<"process" | "automation">().notNull().default("automation"),
  status: text("status").$type<FlowStatus>().notNull().default("draft"),
  draftXml: text("draft_xml").notNull(),
  triggerType: text("trigger_type"),
  triggerConfig: jsonb("trigger_config").$type<Record<string, unknown>>().notNull().default({}),
  activeVersionId: uuid("active_version_id"),
  templateKey: text("template_key"),
  /** Processo de aprovação gerado por um formulário: quem o edita é o formulário. */
  formId: uuid("form_id"),
  rev: integer("rev").notNull().default(1),
  createdBy: uuid("created_by"),
  updatedBy: uuid("updated_by"),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
});

export const flowVersions = pgTable("flow_versions", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  flowId: uuid("flow_id").notNull(),
  version: integer("version").notNull(),
  xml: text("xml").notNull(),
  triggerType: text("trigger_type").notNull(),
  triggerConfig: jsonb("trigger_config").$type<Record<string, unknown>>().notNull().default({}),
  publishedBy: uuid("published_by"),
  publishedAt: ts("published_at"),
});

export const flowEvents = pgTable("flow_events", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  type: text("type").notNull(),
  ticketId: uuid("ticket_id").notNull(),
  flowId: uuid("flow_id"),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  originFlowId: uuid("origin_flow_id"),
  depth: smallint("depth").notNull().default(0),
  dedupeKey: text("dedupe_key"),
  attempts: smallint("attempts").notNull().default(0),
  runAfter: ts("run_after"),
  processedAt: tsNull("processed_at"),
  error: text("error"),
  createdAt: ts("created_at"),
});

export type FlowInstanceStatus = "running" | "completed" | "failed" | "cancelled";
export const flowInstances = pgTable("flow_instances", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  flowId: uuid("flow_id").notNull(),
  versionId: uuid("version_id").notNull(),
  ticketId: uuid("ticket_id"),
  eventId: uuid("event_id"),
  triggerType: text("trigger_type").notNull(),
  startedBy: uuid("started_by"),
  /** Caso de processo: número por organização (o banco atribui) e título. */
  number: bigint("number", { mode: "number" }),
  title: text("title"),
  /** Registro que este caso propõe mudar. */
  recordId: uuid("record_id"),
  /** Etapa de outro caso que abriu este (subprocesso). */
  parentJobId: uuid("parent_job_id"),
  /** De onde veio o pedido; os dados de quem pediu só existem quando não é da equipe. */
  origin: text("origin").$type<FlowOrigin>().notNull().default("team"),
  requesterName: text("requester_name"),
  requesterEmail: text("requester_email"),
  requesterCompany: text("requester_company"),
  trackHash: text("track_hash"),
  status: text("status").$type<FlowInstanceStatus>().notNull().default("running"),
  /** InstanceState do motor (@axion/flow). */
  state: jsonb("state").$type<unknown>().notNull(),
  depth: smallint("depth").notNull().default(0),
  error: text("error"),
  startedAt: ts("started_at"),
  finishedAt: tsNull("finished_at"),
});

export type FlowJobKind = "action" | "timer" | "task" | "message" | "approval" | "call";
export const flowJobs = pgTable("flow_jobs", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  instanceId: uuid("instance_id").notNull(),
  ticketId: uuid("ticket_id"),
  tokenId: text("token_id").notNull(),
  nodeId: text("node_id").notNull(),
  nodeName: text("node_name"),
  kind: text("kind").$type<FlowJobKind>().notNull(),
  taskType: text("task_type"),
  status: text("status").$type<"queued" | "running" | "waiting" | "done" | "failed" | "cancelled">().notNull(),
  runAfter: tsNull("run_after"),
  attempts: smallint("attempts").notNull().default(0),
  messageName: text("message_name"),
  assigneeRole: memberRole("assignee_role"),
  assigneeId: uuid("assignee_id"),
  assigneeTeamId: uuid("assignee_team_id"),
  /** Espera quem pediu, que não é da equipe. */
  external: boolean("external").notNull().default(false),
  instructions: text("instructions"),
  outcomes: jsonb("outcomes").$type<{ key: string; label: string; optionalForm?: boolean; commentRequired?: boolean }[]>(),
  dueAt: tsNull("due_at"),
  overdueAt: tsNull("overdue_at"),
  approvalId: uuid("approval_id"),
  output: jsonb("output").$type<Record<string, unknown>>(),
  error: text("error"),
  completedBy: uuid("completed_by"),
  createdAt: ts("created_at"),
  finishedAt: tsNull("finished_at"),
});

/** Arquivo de formulário; `instanceId` nulo = enviado e ainda não usado. */
export const flowFiles = pgTable("flow_files", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  instanceId: uuid("instance_id"),
  recordId: uuid("record_id"),
  /** Enviado sem conta: só vale neste processo. */
  flowId: uuid("flow_id"),
  fileName: text("file_name").notNull(),
  contentType: text("content_type").notNull(),
  sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
  storageKey: text("storage_key").notNull(),
  sha256: char("sha256", { length: 64 }).notNull(),
  uploadedBy: uuid("uploaded_by"),
  createdAt: ts("created_at"),
});

/** Biblioteca de formulários; `draft` e `spec` são o FormSpec de @axion/flow. */
export const forms = pgTable("forms", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  name: text("name").notNull(),
  description: text("description"),
  status: text("status").$type<"draft" | "active" | "archived">().notNull().default("draft"),
  draft: jsonb("draft").$type<unknown>().notNull(),
  rev: integer("rev").notNull().default(1),
  activeVersionId: uuid("active_version_id"),
  lastNumber: bigint("last_number", { mode: "number" }).notNull().default(0),
  createdBy: uuid("created_by"),
  updatedBy: uuid("updated_by"),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
});
export const formVersions = pgTable("form_versions", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  formId: uuid("form_id").notNull(),
  version: integer("version").notNull(),
  spec: jsonb("spec").$type<unknown>().notNull(),
  publishedBy: uuid("published_by"),
  publishedAt: ts("published_at"),
});
/** Registro de um cadastro: o que valeu depois de aprovado, se o formulário pede aprovação. */
export const formRecords = pgTable("form_records", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  formId: uuid("form_id").notNull(),
  versionId: uuid("version_id").notNull(),
  number: bigint("number", { mode: "number" }).notNull(),
  title: text("title").notNull(),
  data: jsonb("data").$type<Record<string, unknown>>().notNull(),
  search: text("search").notNull().default(""),
  uniqueValue: text("unique_value"),
  status: text("status").$type<"active" | "archived">().notNull().default("active"),
  rev: integer("rev").notNull().default(1),
  instanceId: uuid("instance_id"),
  createdBy: uuid("created_by"),
  updatedBy: uuid("updated_by"),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
});
export const formRecordEvents = pgTable("form_record_events", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  recordId: uuid("record_id").notNull(),
  event: text("event").$type<"created" | "updated" | "archived" | "restored">().notNull(),
  changes: jsonb("changes").$type<Record<string, [unknown, unknown]>>().notNull().default({}),
  instanceId: uuid("instance_id"),
  actorId: uuid("actor_id"),
  createdAt: tsNull("created_at").notNull().default(sql`clock_timestamp()`),
});

export const flowSteps = pgTable("flow_steps", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  seq: bigint("seq", { mode: "number" }).generatedAlwaysAsIdentity(),
  tenantId: uuid("tenant_id").notNull(),
  instanceId: uuid("instance_id").notNull(),
  nodeId: text("node_id"),
  nodeName: text("node_name"),
  nodeType: text("node_type"),
  event: text("event").$type<"entered" | "completed" | "failed" | "retried" | "overdue" | "cancelled" | "reassigned">().notNull(),
  detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
  actorId: uuid("actor_id"),
  createdAt: tsNull("created_at").notNull().default(sql`clock_timestamp()`),
});

export const emailOutbox = pgTable("email_outbox", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  identityId: uuid("identity_id"),
  /** Destinatário sem vínculo (convite, contato sem portal). */
  toEmail: citext("to_email"),
  toName: text("to_name"),
  toLocale: text("to_locale"),
  kind: text("kind").notNull(),
  data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
  status: text("status").$type<"pending" | "sending" | "sent" | "failed" | "skipped">().notNull().default("pending"),
  attempts: smallint("attempts").notNull().default(0),
  runAfter: ts("run_after"),
  lastError: text("last_error"),
  sentAt: tsNull("sent_at"),
  createdAt: ts("created_at"),
});

// ---- Documentos de conhecimento e exemplos de atendimento (0051) ----
export const kbDocuments = pgTable("kb_documents", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  title: text("title").notNull(),
  source: text("source").$type<"file" | "url">().notNull(),
  fileName: text("file_name"),
  url: text("url"),
  storageKey: text("storage_key"),
  sha256: text("sha256"),
  sizeBytes: integer("size_bytes").notNull().default(0),
  status: text("status").$type<"queued" | "processing" | "ready" | "failed">().notNull().default("queued"),
  error: text("error"),
  attempts: integer("attempts").notNull().default(0),
  runAfter: ts("run_after"),
  revision: uuid("revision").notNull().defaultRandom(),
  content: text("content"),
  contentSha256: text("content_sha256"),
  truncated: boolean("truncated").notNull().default(false),
  version: integer("version").notNull().default(0),
  publishedVersion: integer("published_version"),
  collection: text("collection"),
  categoryId: uuid("category_id"),
  clientOrgId: uuid("client_org_id"),
  visibility: messageVisibility("visibility").notNull().default("internal"),
  locale: localeCode("locale").notNull().default("pt-BR"),
  validUntil: date("valid_until"),
  articleId: uuid("article_id"),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
});

export const kbDocumentVersions = pgTable("kb_document_versions", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  documentId: uuid("document_id").notNull(),
  version: integer("version").notNull(),
  fileName: text("file_name"),
  content: text("content").notNull(),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at"),
});

export const aiExamples = pgTable("ai_examples", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  name: text("name").notNull(),
  context: text("context").notNull().default(""),
  question: text("question").notNull(),
  expectedAnswer: text("expected_answer").notNull(),
  procedure: text("procedure").notNull().default(""),
  avoidAnswer: text("avoid_answer").notNull().default(""),
  notes: text("notes").notNull().default(""),
  skill: text("skill"),
  categoryId: uuid("category_id"),
  audience: text("audience").$type<"all" | "staff" | "portal">().notNull().default("all"),
  active: boolean("active").notNull().default(true),
  version: integer("version").notNull().default(1),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
});

export const aiExampleVersions = pgTable("ai_example_versions", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  exampleId: uuid("example_id").notNull(),
  version: integer("version").notNull(),
  data: jsonb("data").$type<Record<string, unknown>>().notNull(),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at"),
});

// ---- Personalidade e habilidades (0052) ----
export const aiBehavior = pgTable("ai_behavior", {
  tenantId: uuid("tenant_id").notNull(),
  scope: text("scope").notNull(),
  settings: jsonb("settings").$type<Record<string, unknown>>().notNull(),
  updatedBy: uuid("updated_by"),
  updatedAt: ts("updated_at"),
}, (t) => [primaryKey({ columns: [t.tenantId, t.scope] })]);

export const aiSkillSettings = pgTable("ai_skill_settings", {
  tenantId: uuid("tenant_id").notNull(),
  skill: text("skill").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  managersOnly: boolean("managers_only").notNull().default(false),
  instructions: text("instructions").notNull().default(""),
  updatedBy: uuid("updated_by"),
  updatedAt: ts("updated_at"),
}, (t) => [primaryKey({ columns: [t.tenantId, t.skill] })]);

export const aiConfigVersions = pgTable("ai_config_versions", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  kind: text("kind").$type<"behavior" | "skill">().notNull(),
  key: text("key").notNull(),
  version: integer("version").notNull(),
  data: jsonb("data").$type<Record<string, unknown>>().notNull(),
  published: boolean("published").notNull(),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at"),
});

// ---- Laboratório (0053) ----
export const aiTestRuns = pgTable("ai_test_runs", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  audience: text("audience").$type<"staff" | "portal" | "triage">().notNull(),
  question: text("question").notNull(),
  setup: jsonb("setup").$type<Record<string, unknown>>().notNull(),
  answer: text("answer").notNull(),
  trace: jsonb("trace").$type<Record<string, unknown>>().notNull(),
  status: aiRunStatus("status").notNull(),
  provider: text("provider").notNull(),
  model: text("model").notNull(),
  latencyMs: integer("latency_ms").notNull(),
  tokens: integer("tokens").notNull(),
  verdict: text("verdict").$type<"correct" | "partial" | "incorrect" | "inappropriate" | "review">(),
  comment: text("comment").notNull().default(""),
  publishedAt: tsNull("published_at"),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at"),
});

/** Decisão sobre cada recomendação da Central da IA (0054). */
export const aiRecommendations = pgTable("ai_recommendations", {
  tenantId: uuid("tenant_id").notNull(),
  key: text("key").notNull(),
  status: text("status").$type<"approved" | "rejected" | "postponed" | "task" | "forwarded">().notNull(),
  evidenceCount: integer("evidence_count").notNull(),
  postponeUntil: tsNull("postpone_until"),
  ticketId: uuid("ticket_id"),
  decidedBy: uuid("decided_by"),
  decidedAt: ts("decided_at"),
}, (t) => [primaryKey({ columns: [t.tenantId, t.key] })]);

/** Especialistas da IA (0055): instruções ligadas a palavras-chave. */
export const aiAgents = pgTable("ai_agents", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  name: text("name").notNull(),
  instructions: text("instructions").notNull(),
  keywords: text("keywords").array().notNull(),
  modules: text("modules").array().$type<("staff" | "portal" | "triage")[]>().notNull(),
  active: boolean("active").notNull().default(true),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
});

/** Painéis de indicadores (0060): o que mostrar, quem vê e o padrão de cada papel. */
export const dashboards = pgTable("dashboards", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  ownerId: uuid("owner_id").notNull(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  visibility: text("visibility").$type<"private" | "shared" | "org">().notNull().default("private"),
  widgets: jsonb("widgets").$type<unknown[]>().notNull().default([]),
  filters: jsonb("filters").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
});

export const dashboardShares = pgTable("dashboard_shares", {
  tenantId: uuid("tenant_id").notNull(),
  dashboardId: uuid("dashboard_id").notNull(),
  teamId: uuid("team_id"),
  role: memberRole("role"),
});

export const dashboardRoleDefaults = pgTable("dashboard_role_defaults", {
  tenantId: uuid("tenant_id").notNull(),
  role: memberRole("role").notNull(),
  dashboardId: uuid("dashboard_id").notNull(),
}, (t) => [primaryKey({ columns: [t.tenantId, t.role] })]);

export const notificationTemplates = pgTable("notification_templates", {
  tenantId: uuid("tenant_id").notNull(),
  event: text("event").notNull(),
  locale: text("locale").notNull(),
  subject: text("subject").notNull(),
  body: text("body").notNull(),
  updatedBy: uuid("updated_by"),
  updatedAt: ts("updated_at"),
}, (t) => [primaryKey({ columns: [t.tenantId, t.event, t.locale] })]);

export const notificationSettings = pgTable("notification_settings", {
  tenantId: uuid("tenant_id").primaryKey(),
  disabledEvents: text("disabled_events").array().notNull().default(sql`'{}'`),
  csatEnabled: boolean("csat_enabled").notNull().default(true),
  csatOn: text("csat_on").$type<"closed" | "resolved">().notNull().default("resolved"),
  csatExpiryDays: smallint("csat_expiry_days").notNull().default(14),
  npsEnabled: boolean("nps_enabled").notNull().default(false),
  npsEveryDays: smallint("nps_every_days").notNull().default(90),
  minIntervalDays: smallint("min_interval_days").notNull().default(7),
  updatedAt: ts("updated_at"),
});

/** Pesquisas CSAT (1 a 5) e NPS (0 a 10). Respondida = answeredAt preenchido. */
export const surveys = pgTable("surveys", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  kind: text("kind").$type<"csat" | "nps">().notNull(),
  ticketId: uuid("ticket_id"),
  contactId: uuid("contact_id"),
  identityId: uuid("identity_id"),
  clientOrgId: uuid("client_org_id"),
  technicianId: uuid("technician_id"),
  tokenHash: text("token_hash").notNull().unique(),
  score: smallint("score"),
  comment: text("comment"),
  answeredVia: text("answered_via").$type<"link" | "portal">(),
  answeredAt: tsNull("answered_at"),
  emailedAt: tsNull("emailed_at"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: ts("created_at"),
});

// ---------- AXION Sign (ADR-055) ----------
export const signDocuments = pgTable("sign_documents", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  title: text("title").notNull(),
  message: text("message"),
  fileName: text("file_name").notNull(),
  storageKey: text("storage_key").notNull(),
  sha256: text("sha256").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  pageCount: integer("page_count").notNull(),
  status: text("status").$type<"draft" | "pending" | "completed" | "refused" | "cancelled">().notNull().default("draft"),
  sequential: boolean("sequential").notNull().default(false),
  refusable: boolean("refusable").notNull().default(true),
  requireCode: boolean("require_code").notNull().default(false),
  deadlineAt: tsNull("deadline_at"),
  clientOrgId: uuid("client_org_id"),
  ticketId: uuid("ticket_id"),
  createdBy: uuid("created_by"),
  verifyCode: text("verify_code").notNull().unique(),
  signedKey: text("signed_key"),
  signedSha256: text("signed_sha256"),
  sentAt: tsNull("sent_at"),
  completedAt: tsNull("completed_at"),
  createdAt: ts("created_at"),
});

export const signSigners = pgTable("sign_signers", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  documentId: uuid("document_id").notNull(),
  position: smallint("position").notNull(),
  name: text("name").notNull(),
  email: citext("email").notNull(),
  action: text("action").$type<"sign" | "approve" | "witness">().notNull().default("sign"),
  tokenHash: text("token_hash").notNull().unique(),
  status: text("status").$type<"pending" | "signed" | "refused">().notNull().default("pending"),
  invitedAt: tsNull("invited_at"),
  viewedAt: tsNull("viewed_at"),
  signedAt: tsNull("signed_at"),
  refusedAt: tsNull("refused_at"),
  refuseReason: text("refuse_reason"),
  signedName: text("signed_name"),
  taxId: text("tax_id"),
  signatureType: text("signature_type").$type<"drawn" | "typed">(),
  signatureData: text("signature_data"),
  ip: inet("ip"),
  userAgent: text("user_agent"),
  codeHash: text("code_hash"),
  codeExpiresAt: tsNull("code_expires_at"),
  codeSentAt: tsNull("code_sent_at"),
  codeAttempts: smallint("code_attempts").notNull().default(0),
  emailVerifiedAt: tsNull("email_verified_at"),
});

export const signEvents = pgTable("sign_events", {
  id: uuid("id").primaryKey().default(sql`uuid_v7()`),
  tenantId: uuid("tenant_id").notNull(),
  documentId: uuid("document_id").notNull(),
  signerId: uuid("signer_id"),
  seq: integer("seq").notNull(),
  type: text("type").notNull(),
  ip: inet("ip"),
  userAgent: text("user_agent"),
  data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
  prevHash: text("prev_hash").notNull(),
  hash: text("hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
});
