import { BadRequestException, ConflictException, Injectable } from "@nestjs/common";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { aiBehavior, aiConfigVersions, aiExamples, aiSkillSettings, identities, withContext, type Db, type Tx } from "@axion/db";
import { AuditService } from "../../audit/audit.service.js";
import { mapDbError, notFound } from "../../common/errors.js";
import type { TenantCtx } from "../../common/tenant.guard.js";
import { InjectDb } from "../../db/db.module.js";
import { environmentBlock, guidanceBlock } from "../assistant/prompt.js";
import { behaviorBlock, DETAIL, effective, EMOJI, FORMALITY, LANGUAGE, loadConfig, MODULES, SCOPES, TONES, type Module, type Scope } from "../behavior.js";
import { SKILLS } from "./skills.js";

const pick = <T extends readonly [string, ...string[]]>(v: T) => z.enum(v).nullable().default(null);
export const behaviorSchema = z.object({
  tone: pick(TONES), formality: pick(FORMALITY), detail: pick(DETAIL), language: pick(LANGUAGE), emoji: pick(EMOJI),
  instructions: z.string().trim().max(1500).default(""),
});
export const skillSettingSchema = z.object({
  enabled: z.boolean().default(true), managersOnly: z.boolean().default(false), instructions: z.string().trim().max(600).default(""),
});
export const versionKind = z.enum(["behavior", "skill"]);
export type Kind = z.infer<typeof versionKind>;

/** Confere que a chave existe para o tipo (escopo de comportamento ou habilidade do catálogo) e valida os campos. */
export function parseConfig(kind: Kind, key: string, data: unknown): Record<string, unknown> {
  if (kind === "behavior" ? !(SCOPES as readonly string[]).includes(key) : !SKILLS.some((s) => s.key === key)) throw notFound(kind === "behavior" ? "scope" : "skill");
  const parsed = (kind === "behavior" ? behaviorSchema : skillSettingSchema).safeParse(data ?? {});
  if (!parsed.success) throw new BadRequestException({ code: "invalid_input", issues: parsed.error.issues.map((i) => i.path.join(".")) });
  return parsed.data;
}

/** Personalidade e habilidades: o que vale, rascunhos, histórico e prévia das instruções. */
@Injectable()
export class AiConfigService {
  constructor(@InjectDb() private readonly db: Db, private readonly audit: AuditService) {}

  private tx<T>(ctx: TenantCtx, fn: (tx: Tx) => Promise<T>) {
    return withContext(this.db, { tenantId: ctx.tenantId, identityId: ctx.identityId }, fn).catch(mapDbError);
  }

  behavior(ctx: TenantCtx) {
    return this.tx(ctx, async (tx) => {
      const config = await loadConfig(tx);
      return { scopes: SCOPES.map((scope) => ({ scope, settings: behaviorSchema.parse(config.behavior[scope] ?? {}) })), drafts: await this.pendingDrafts(tx, "behavior") };
    });
  }

  skillSettings(ctx: TenantCtx) {
    return this.tx(ctx, async (tx) => {
      const config = await loadConfig(tx);
      const examples = await tx.select({ skill: aiExamples.skill, n: sql<number>`count(*)::int` }).from(aiExamples).where(eq(aiExamples.active, true)).groupBy(aiExamples.skill);
      return {
        items: SKILLS.map((s) => ({ key: s.key, ...skillSettingSchema.parse(config.skills[s.key] ?? {}), examples: examples.find((e) => e.skill === s.key)?.n ?? 0 })),
        drafts: await this.pendingDrafts(tx, "skill"),
      };
    });
  }

  /** Rascunhos mais novos que a última publicação da mesma chave. */
  private async pendingDrafts(tx: Tx, kind: Kind) {
    const rows = (await tx.execute(sql`
      SELECT DISTINCT ON (key) key, version, data, published FROM ai_config_versions WHERE kind = ${kind} ORDER BY key, version DESC`)) as unknown as { key: string; version: number; data: unknown; published: boolean }[];
    return rows.filter((r) => !r.published).map((r) => ({ key: r.key, version: r.version, data: r.data }));
  }

  /** O texto exato que as configurações acrescentam às instruções da IA. Nenhum modelo é chamado. */
  preview(ctx: TenantCtx, module: Module) {
    return this.tx(ctx, async (tx) => {
      const { aiContext, aiGuidance } = await import("@axion/db");
      const config = await loadConfig(tx);
      const [environment] = await tx.select().from(aiContext).limit(1);
      const rules = await tx.select({ title: aiGuidance.title, content: aiGuidance.content, audience: aiGuidance.audience }).from(aiGuidance).where(eq(aiGuidance.active, true)).orderBy(aiGuidance.createdAt, aiGuidance.id);
      const audience = module === "portal" ? "portal" : "staff";
      // A triagem recebe só o jeito de trabalhar: contexto e regras são da conversa.
      const text = module === "triage" ? behaviorBlock(config, module)
        : environmentBlock(environment, audience) + guidanceBlock(rules.filter((r) => r.audience === "all" || r.audience === audience)) + behaviorBlock(config, module);
      return { module, effective: effective(config, module), text: text.trim() };
    });
  }

  private async nextVersion(tx: Tx, ctx: TenantCtx, kind: Kind, key: string, data: Record<string, unknown>, published: boolean) {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`ai_config:${ctx.tenantId}:${kind}:${key}`}))`);
    const [last] = await tx.select({ v: aiConfigVersions.version }).from(aiConfigVersions)
      .where(and(eq(aiConfigVersions.kind, kind), eq(aiConfigVersions.key, key))).orderBy(desc(aiConfigVersions.version)).limit(1);
    const version = (last?.v ?? 0) + 1;
    await tx.insert(aiConfigVersions).values({ tenantId: ctx.tenantId, kind, key, version, data, published, createdBy: ctx.identityId });
    return version;
  }

  private async publishIn(tx: Tx, ctx: TenantCtx, kind: Kind, key: string, data: Record<string, unknown>, action: string, extra?: Record<string, unknown>) {
    const version = await this.nextVersion(tx, ctx, kind, key, data, true);
    const stamp = { updatedBy: ctx.identityId, updatedAt: new Date() };
    let before: unknown;
    if (kind === "behavior") {
      [before] = (await tx.select({ settings: aiBehavior.settings }).from(aiBehavior).where(eq(aiBehavior.scope, key))).map((r) => r.settings);
      await tx.insert(aiBehavior).values({ tenantId: ctx.tenantId, scope: key, settings: data, ...stamp }).onConflictDoUpdate({ target: [aiBehavior.tenantId, aiBehavior.scope], set: { settings: data, ...stamp } });
    } else {
      const v = data as z.infer<typeof skillSettingSchema>;
      [before] = await tx.select({ enabled: aiSkillSettings.enabled, managersOnly: aiSkillSettings.managersOnly, instructions: aiSkillSettings.instructions }).from(aiSkillSettings).where(eq(aiSkillSettings.skill, key));
      await tx.insert(aiSkillSettings).values({ tenantId: ctx.tenantId, skill: key, ...v, ...stamp }).onConflictDoUpdate({ target: [aiSkillSettings.tenantId, aiSkillSettings.skill], set: { ...v, ...stamp } });
    }
    await this.audit.record(tx, {
      tenantId: ctx.tenantId, actorType: "user", actorId: ctx.identityId, action, targetType: `ai_${kind}`, targetId: ctx.tenantId,
      metadata: { name: key, version, before: before ?? null, after: data, ...extra }, ip: ctx.ip,
    });
    return { version };
  }

  /** draft = guarda para testar no Laboratório, sem mudar o que a IA faz. */
  save(ctx: TenantCtx, kind: Kind, key: string, body: unknown, draft: boolean) {
    const data = parseConfig(kind, key, body);
    return this.tx(ctx, async (tx) => {
      if (!draft) return this.publishIn(tx, ctx, kind, key, data, `ai.${kind}_published`);
      const version = await this.nextVersion(tx, ctx, kind, key, data, false);
      await this.audit.record(tx, { tenantId: ctx.tenantId, actorType: "user", actorId: ctx.identityId, action: `ai.${kind}_drafted`, targetType: `ai_${kind}`, targetId: ctx.tenantId, metadata: { name: key, version }, ip: ctx.ip });
      return { version };
    });
  }

  versions(ctx: TenantCtx, kind: Kind, key: string) {
    return this.tx(ctx, (tx) => tx.select({ version: aiConfigVersions.version, data: aiConfigVersions.data, published: aiConfigVersions.published, createdAt: aiConfigVersions.createdAt, person: identities.name })
      .from(aiConfigVersions).leftJoin(identities, eq(identities.id, aiConfigVersions.createdBy))
      .where(and(eq(aiConfigVersions.kind, kind), eq(aiConfigVersions.key, key))).orderBy(desc(aiConfigVersions.version)).limit(30));
  }

  /** Põe uma versão (rascunho aprovado ou versão antiga) para valer, como versão nova. */
  publish(ctx: TenantCtx, kind: Kind, key: string, version: number) {
    return this.tx(ctx, async (tx) => {
      const [old] = await tx.select().from(aiConfigVersions).where(and(eq(aiConfigVersions.kind, kind), eq(aiConfigVersions.key, key), eq(aiConfigVersions.version, version))).limit(1);
      if (!old) throw notFound("version");
      const data = parseConfig(kind, key, old.data);
      const [newer] = await tx.select({ v: aiConfigVersions.version }).from(aiConfigVersions)
        .where(and(eq(aiConfigVersions.kind, kind), eq(aiConfigVersions.key, key))).orderBy(desc(aiConfigVersions.version)).limit(1);
      // Rascunho velho não passa por cima de algo publicado depois sem a pessoa ver.
      if (!old.published && newer!.v !== version) throw new ConflictException({ code: "draft_outdated" });
      return this.publishIn(tx, ctx, kind, key, data, `ai.${kind}_published`, { fromVersion: version });
    });
  }
}
