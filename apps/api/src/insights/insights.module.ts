import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { TenantGuard } from "../common/tenant.guard.js";
import { InsightsController } from "./insights.controller.js";
import { InsightsService } from "./insights.service.js";

@Module({ imports: [AuthModule], controllers: [InsightsController], providers: [InsightsService, TenantGuard], exports: [InsightsService] })
export class InsightsModule {}
