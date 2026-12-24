import { Module } from "@nestjs/common";
import { AiModule } from "../ai/ai.module.js";
import { AuthModule } from "../auth/auth.module.js";
import { TenantGuard } from "../common/tenant.guard.js";
import { DeskModule } from "../desk/desk.module.js";
import { FlowController } from "./flow.controller.js";
import { DeliveriesController, DeliveriesService } from "./deliveries.js";
import { FlowHooksController, FlowHooksService, HooksController } from "./hooks.js";
import { ExternalService, FlowAccessController, PortalFlowsController, PublicRequestsController } from "./external.js";
import { FormsController, FormsService } from "./forms.js";
import { FlowInsights } from "./flow.insights.js";
import { FlowRuntime } from "./flow.runtime.js";
import { FlowService } from "./flow.service.js";
import { FlowWorker } from "./flow.worker.js";
import { NotificationsController, NotificationsService } from "./notifications.js";
import { RecordStore } from "./records.js";
import { WebhookController, WebhookService } from "./webhooks.js";

@Module({
  imports: [AuthModule, DeskModule, AiModule],
  controllers: [FlowController, FlowHooksController, HooksController, NotificationsController, WebhookController, DeliveriesController, FormsController, FlowAccessController, PortalFlowsController, PublicRequestsController],
  providers: [FlowService, FlowInsights, FlowRuntime, FlowWorker, NotificationsService, WebhookService, FlowHooksService, DeliveriesService, FormsService, ExternalService, RecordStore, TenantGuard],
})
export class FlowModule {}
