import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from "@nestjs/common";
import { z } from "zod";
import { Ctx, STAFF, Tenant, type TenantCtx } from "../common/tenant.guard.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { AiService } from "./ai.service.js";

const uuid = new ParseUUIDPipe({ version: undefined });
const decideSchema = z.object({ reason: z.string().trim().max(500).optional() });
/** reply: resposta revisada por quem aprova (só na proposta de fluxo). */
const approveSchema = decideSchema.extend({ reply: z.string().trim().min(1).max(50_000).optional() });

@Controller()
@Tenant(...STAFF)
export class AiController {
  constructor(private readonly ai: AiService) {}

  @Get("ai/status") status(@Ctx() c: TenantCtx) { return this.ai.tenantStatus(c); }

  @Get("tickets/:id/ai")
  forTicket(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.ai.forTicket(c, id); }

  @Post("tickets/:id/ai/triage")
  triage(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.ai.triageTicket(c, id); }

  @Post("ai/approvals/:id/approve") @HttpCode(200)
  approve(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(approveSchema)) b: { reason?: string; reply?: string }) {
    return this.ai.decide(c, id, true, b.reason, b.reply);
  }

  @Post("ai/approvals/:id/reject") @HttpCode(200)
  reject(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(decideSchema)) b: { reason?: string }) {
    return this.ai.decide(c, id, false, b.reason);
  }
}
