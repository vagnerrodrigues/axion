import { Module } from "@nestjs/common";
import { AiModule } from "../ai/ai.module.js";
import { AuthModule } from "../auth/auth.module.js";
import { TenantGuard } from "../common/tenant.guard.js";
import { DeskModule } from "../desk/desk.module.js";
import { FlowController } from "./flow.controller.js";
import { FlowRuntime } from "./flow.runtime.js";
import { FlowService } from "./flow.service.js";
import { FlowWorker } from "./flow.worker.js";
import { NotificationsController, NotificationsService } from "./notifications.js";
import { WebhookController, WebhookService } from "./webhooks.js";

@Module({
  imports: [AuthModule, DeskModule, AiModule],
  controllers: [FlowController, NotificationsController, WebhookController],
  providers: [FlowService, FlowRuntime, FlowWorker, NotificationsService, WebhookService, TenantGuard],
})
export class FlowModule {}
