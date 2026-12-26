import { Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Put, Query } from "@nestjs/common";
import { z } from "zod";
import { Ctx, MANAGERS, Tenant, type TenantCtx } from "../../common/tenant.guard.js";
import { ZodPipe } from "../../common/zod.pipe.js";
import { AiCenterService } from "./center.service.js";
import { AiEcosystemService } from "./ecosystem.service.js";
import { examplePatchSchema, exampleSchema, ExamplesService, type ExampleInput, type ExamplePatch } from "./examples.js";
import { SKILL_KEYS } from "./skills.js";
import { acceptSchema, contextSchema, guidancePatchSchema, guidanceSchema, TrainingService, type AcceptInput, type ContextInput, type GuidanceInput, type GuidancePatch } from "./training.service.js";
import { AiConfigService, versionKind, type Kind } from "./config.js";
import { MODULES, type Module } from "../behavior.js";
import { labRateSchema, labRunSchema, LabService, type LabRate, type LabRun } from "./lab.js";

import { decisionSchema, evaluationsSchema, MonitoringService, type Decision, type EvaluationsFilter } from "./monitoring.js";

import { agentPatchSchema, agentSchema, AgentsService, type AgentInput, type AgentPatch } from "./agents.js";

const daysSchema = z.object({ days: z.enum(["7", "30", "90"]).default("30").transform(Number) });
const runsSchema = z.object({
  skill: z.enum(SKILL_KEYS).optional(),
  status: z.enum(["succeeded", "failed", "refused", "pending"]).optional(),
  before: z.uuid().optional(),
});
export type RunsFilter = z.infer<typeof runsSchema>;
const feedbackFilter = z.object({ filter: z.enum(["pending", "all"]).default("pending") });
const previewSchema = z.object({ module: z.enum(MODULES).default("staff") });
const draftSchema = z.object({ draft: z.enum(["true", "false"]).default("false").transform((v) => v === "true") });
const matchSchema = z.object({ module: z.enum(MODULES).default("staff"), question: z.string().trim().min(1).max(2000) });
const uuid = new ParseUUIDPipe({ version: undefined });

/** Central da IA: o que a IA fez, com que resultado e o que ela sabe fazer. Só admin e gestor. */
@Controller("ai/center")
@Tenant(...MANAGERS)
export class AiCenterController {
  constructor(private readonly center: AiCenterService, private readonly training: TrainingService, private readonly ecosystem: AiEcosystemService, private readonly examples: ExamplesService, private readonly config: AiConfigService, private readonly lab: LabService, private readonly monitoring: MonitoringService, private readonly agents: AgentsService) {}

  @Get() overview(@Ctx() c: TenantCtx, @Query(new ZodPipe(daysSchema)) q: { days: number }) { return this.center.overview(c, q.days); }
  @Get("skills") skills(@Ctx() c: TenantCtx, @Query(new ZodPipe(daysSchema)) q: { days: number }) { return this.center.skills(c, q.days); }
  @Get("runs") runs(@Ctx() c: TenantCtx, @Query(new ZodPipe(runsSchema)) q: RunsFilter) { return this.center.runs(c, q); }

  @Get("runs/:id") runDetail(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.monitoring.detail(c, id); }
  @Get("evaluations") evaluations(@Ctx() c: TenantCtx, @Query(new ZodPipe(evaluationsSchema)) q: EvaluationsFilter) { return this.monitoring.evaluations(c, q); }
  @Get("recommendations") recommendations(@Ctx() c: TenantCtx) { return this.monitoring.recommendations(c); }
  @Post("recommendations/decision") @HttpCode(200)
  decide(@Ctx() c: TenantCtx, @Body(new ZodPipe(decisionSchema)) body: Decision) { return this.monitoring.decide(c, body); }

  @Get("gaps") gaps(@Ctx() c: TenantCtx) { return this.monitoring.gaps(c); }
  @Get("agents") listAgents(@Ctx() c: TenantCtx) { return this.agents.list(c); }
  @Get("agents/match") matchAgent(@Ctx() c: TenantCtx, @Query(new ZodPipe(matchSchema)) q: { module: Module; question: string }) { return this.agents.match(c, q.module, q.question); }
  @Post("agents") createAgent(@Ctx() c: TenantCtx, @Body(new ZodPipe(agentSchema)) body: AgentInput) { return this.agents.create(c, body); }
  @Patch("agents/:id") updateAgent(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(agentPatchSchema)) body: AgentPatch) { return this.agents.update(c, id, body); }
  @Delete("agents/:id") @HttpCode(204)
  async removeAgent(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { await this.agents.remove(c, id); }

  @Get("examples") listExamples(@Ctx() c: TenantCtx) { return this.examples.list(c); }
  @Post("examples") createExample(@Ctx() c: TenantCtx, @Body(new ZodPipe(exampleSchema)) body: ExampleInput) { return this.examples.create(c, body); }
  @Patch("examples/:id") @HttpCode(204)
  async updateExample(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(examplePatchSchema)) body: ExamplePatch) { await this.examples.update(c, id, body); }
  @Delete("examples/:id") @HttpCode(204)
  async removeExample(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { await this.examples.remove(c, id); }
  @Get("examples/:id/versions") exampleVersions(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.examples.versions(c, id); }
  @Post("examples/:id/versions/:version/restore") @HttpCode(204)
  async restoreExample(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Param("version", ParseIntPipe) version: number) { await this.examples.restore(c, id, version); }

  @Get("behavior") behavior(@Ctx() c: TenantCtx) { return this.config.behavior(c); }
  @Get("behavior/preview") preview(@Ctx() c: TenantCtx, @Query(new ZodPipe(previewSchema)) q: { module: Module }) { return this.config.preview(c, q.module); }
  @Get("skill-settings") skillSettings(@Ctx() c: TenantCtx) { return this.config.skillSettings(c); }
  @Put("config/:kind/:key") saveConfig(@Ctx() c: TenantCtx, @Param("kind", new ZodPipe(versionKind)) kind: Kind, @Param("key") key: string, @Query(new ZodPipe(draftSchema)) q: { draft: boolean }, @Body() body: unknown) {
    return this.config.save(c, kind, key, body, q.draft);
  }
  @Get("config/:kind/:key/versions") configVersions(@Ctx() c: TenantCtx, @Param("kind", new ZodPipe(versionKind)) kind: Kind, @Param("key") key: string) { return this.config.versions(c, kind, key); }
  @Post("config/:kind/:key/versions/:version/publish") @HttpCode(200)
  publishConfig(@Ctx() c: TenantCtx, @Param("kind", new ZodPipe(versionKind)) kind: Kind, @Param("key") key: string, @Param("version", ParseIntPipe) version: number) { return this.config.publish(c, kind, key, version); }

  @Get("lab/options") labOptions(@Ctx() c: TenantCtx) { return this.lab.options(c); }
  @Get("lab/runs") labRuns(@Ctx() c: TenantCtx) { return this.lab.list(c); }
  @Post("lab/runs") labRun(@Ctx() c: TenantCtx, @Body(new ZodPipe(labRunSchema)) body: LabRun) { return this.lab.run(c, body); }
  @Patch("lab/runs/:id") @HttpCode(204)
  async labRate(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(labRateSchema)) body: LabRate) { await this.lab.rate(c, id, body); }
  @Post("lab/runs/:id/publish") @HttpCode(204)
  async labPublish(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { await this.lab.publish(c, id); }

  @Get("knowledge") knowledge(@Ctx() c: TenantCtx) { return this.ecosystem.knowledge(c); }
  @Get("integrations") integrations(@Ctx() c: TenantCtx) { return this.ecosystem.integrations(c); }
  @Get("insights") insights(@Ctx() c: TenantCtx) { return this.ecosystem.insights(c); }
  @Get("governance") governance(@Ctx() c: TenantCtx) { return this.ecosystem.governance(c); }
  @Post("governance/restore/:event") @HttpCode(200)
  restore(@Ctx() c: TenantCtx, @Param("event", ParseIntPipe) event: number) { return this.training.restore(c, event); }

  @Get("feedback") feedback(@Ctx() c: TenantCtx, @Query(new ZodPipe(feedbackFilter)) q: { filter: "pending" | "all" }) { return this.training.feedback(c, q.filter); }
  @Post("feedback/:id/reviewed") @HttpCode(204)
  async reviewed(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { await this.training.reviewed(c, id); }

  @Get("context") context(@Ctx() c: TenantCtx) { return this.training.context(c); }
  @Put("context") @HttpCode(204)
  async saveContext(@Ctx() c: TenantCtx, @Body(new ZodPipe(contextSchema)) body: ContextInput) { await this.training.saveContext(c, body); }

  @Get("context/versions") versions(@Ctx() c: TenantCtx) { return this.training.contextVersions(c); }
  @Post("teach/:id/accept") @HttpCode(204)
  async accept(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(acceptSchema)) body: AcceptInput) { await this.training.accept(c, id, body); }
  @Post("teach/:id/discard") @HttpCode(204)
  async discard(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { await this.training.discard(c, id); }

  @Get("guidance") guidance(@Ctx() c: TenantCtx) { return this.training.guidance(c); }
  @Post("guidance") create(@Ctx() c: TenantCtx, @Body(new ZodPipe(guidanceSchema)) body: GuidanceInput) { return this.training.create(c, body); }
  @Patch("guidance/:id") update(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(guidancePatchSchema)) body: GuidancePatch) { return this.training.update(c, id, body); }
  @Delete("guidance/:id") @HttpCode(204)
  async remove(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { await this.training.remove(c, id); }
}
