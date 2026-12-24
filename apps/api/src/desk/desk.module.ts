import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { TenantGuard } from "../common/tenant.guard.js";
import { AttachmentStore } from "./attachment-store.js";
import { ReportsController, StatusTimeService } from "./status-time.js";
import { TicketsController } from "./tickets.controller.js";
import { TicketsService } from "./tickets.service.js";

@Module({
  imports: [AuthModule],
  controllers: [TicketsController, ReportsController],
  providers: [TicketsService, StatusTimeService, AttachmentStore, TenantGuard],
  exports: [TicketsService, AttachmentStore],
})
export class DeskModule {}
