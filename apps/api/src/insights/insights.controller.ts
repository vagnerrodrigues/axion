import { Controller, Get } from "@nestjs/common";
import { Ctx, STAFF, Tenant, type TenantCtx } from "../common/tenant.guard.js";
import { InsightsService } from "./insights.service.js";

@Controller("insights")
@Tenant(...STAFF)
export class InsightsController {
  constructor(private readonly svc: InsightsService) {}

  @Get("cockpit") cockpit(@Ctx() c: TenantCtx) { return this.svc.cockpit(c); }
}
