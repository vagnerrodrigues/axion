import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { TenantGuard } from "../common/tenant.guard.js";
import { DeskModule } from "../desk/desk.module.js";
import { AiController } from "./ai.controller.js";
import { AiGateway } from "./ai.gateway.js";
import { AiService } from "./ai.service.js";

@Module({
  imports: [AuthModule, DeskModule],
  controllers: [AiController],
  providers: [AiGateway, AiService, TenantGuard],
})
export class AiModule {}
