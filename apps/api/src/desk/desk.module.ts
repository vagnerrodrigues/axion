import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { TenantGuard } from "../common/tenant.guard.js";
import { TicketsController } from "./tickets.controller.js";
import { TicketsService } from "./tickets.service.js";

@Module({
  imports: [AuthModule],
  controllers: [TicketsController],
  providers: [TicketsService, TenantGuard],
  exports: [TicketsService],
})
export class DeskModule {}
