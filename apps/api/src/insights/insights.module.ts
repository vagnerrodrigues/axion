import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { TenantGuard } from "../common/tenant.guard.js";
import { DashboardsController } from "./dashboards.controller.js";
import { DashboardsService } from "./dashboards.service.js";
import { InsightsController } from "./insights.controller.js";
import { InsightsService } from "./insights.service.js";

@Module({ imports: [AuthModule], controllers: [InsightsController, DashboardsController], providers: [InsightsService, DashboardsService, TenantGuard], exports: [InsightsService] })
export class InsightsModule {}
