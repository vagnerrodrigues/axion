import { Controller, Get, Query } from "@nestjs/common";
import { z } from "zod";
import { Ctx, MANAGERS, Tenant, type TenantCtx } from "../../common/tenant.guard.js";
import { ZodPipe } from "../../common/zod.pipe.js";
import { AiCenterService } from "./center.service.js";
import { SKILL_KEYS } from "./skills.js";

const daysSchema = z.object({ days: z.enum(["7", "30", "90"]).default("30").transform(Number) });
const runsSchema = z.object({
  skill: z.enum(SKILL_KEYS).optional(),
  status: z.enum(["succeeded", "failed", "refused", "pending"]).optional(),
  before: z.uuid().optional(),
});
export type RunsFilter = z.infer<typeof runsSchema>;

/** Central da IA: o que a IA fez, com que resultado e o que ela sabe fazer. Só admin e gestor. */
@Controller("ai/center")
@Tenant(...MANAGERS)
export class AiCenterController {
  constructor(private readonly center: AiCenterService) {}

  @Get() overview(@Ctx() c: TenantCtx, @Query(new ZodPipe(daysSchema)) q: { days: number }) { return this.center.overview(c, q.days); }
  @Get("skills") skills(@Ctx() c: TenantCtx, @Query(new ZodPipe(daysSchema)) q: { days: number }) { return this.center.skills(c, q.days); }
  @Get("runs") runs(@Ctx() c: TenantCtx, @Query(new ZodPipe(runsSchema)) q: RunsFilter) { return this.center.runs(c, q); }
}
