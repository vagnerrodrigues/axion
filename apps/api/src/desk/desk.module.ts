import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { TenantGuard } from "../common/tenant.guard.js";
import { NotificationsService } from "../flow/notifications.js";
import { MailWorker } from "../mail/mail.worker.js";
import { MentionService } from "../mail/mention.service.js";
import { RequesterNotices } from "../mail/requester-notices.js";
import { AttachmentStore } from "./attachment-store.js";
import { ReportsController, StatusTimeService } from "./status-time.js";
import { TicketsController } from "./tickets.controller.js";
import { TicketsService } from "./tickets.service.js";

@Module({
  imports: [AuthModule],
  controllers: [TicketsController, ReportsController],
  providers: [TicketsService, StatusTimeService, AttachmentStore, TenantGuard, NotificationsService, MentionService, RequesterNotices, MailWorker],
  exports: [TicketsService, AttachmentStore, MailWorker],
})
export class DeskModule {}
