import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { TenantGuard } from "../common/tenant.guard.js";
import { BusinessModule } from "../business/business.module.js";
import { InsightsModule } from "../insights/insights.module.js";
import { ItsmModule } from "../itsm/itsm.module.js";
import { OpsModule } from "../ops/ops.js";
import { TeamModule } from "../team/team.module.js";
import { DeskModule } from "../desk/desk.module.js";
import { PortalModule } from "../portal/portal.js";
import { AiController } from "./ai.controller.js";
import { AiGateway } from "./ai.gateway.js";
import { AiService } from "./ai.service.js";
import { AiWorker } from "./ai.worker.js";
import { PortalVoiceController, VoiceController, VoiceService } from "./voice.js";
import { AssistantController, PortalAssistantController } from "./assistant/assistant.controller.js";
import { AssistantService } from "./assistant/assistant.service.js";
import { AssistantQueries } from "./assistant/queries.js";
import { PortalTools } from "./assistant/portal-tools.js";
import { AssistantTools } from "./assistant/tools.js";
import { ArticleDraftController, ArticleDraftService } from "./article.js";
import { KbModule } from "../kb/kb.js";
import { AiCenterController } from "./center/center.controller.js";
import { AiCenterService } from "./center/center.service.js";
import { ExamplesService } from "./center/examples.js";
import { AiEcosystemService } from "./center/ecosystem.service.js";
import { TrainingService } from "./center/training.service.js";
import { TrainingChatController, TrainingChatService } from "./center/training-chat.js";
import { AiConfigService } from "./center/config.js";
import { LabService } from "./center/lab.js";
import { AgentsService } from "./center/agents.js";
import { MonitoringService } from "./center/monitoring.js";

@Module({
  imports: [AuthModule, DeskModule, BusinessModule, InsightsModule, ItsmModule, TeamModule, OpsModule, PortalModule, KbModule],
  controllers: [AiController, AssistantController, PortalAssistantController, AiCenterController, TrainingChatController, ArticleDraftController, VoiceController, PortalVoiceController],
  providers: [AiGateway, AiService, AiWorker, AssistantService, AssistantTools, PortalTools, AssistantQueries, AiCenterService, AiEcosystemService, ExamplesService, AiConfigService, LabService, MonitoringService, AgentsService, TrainingService, TrainingChatService, ArticleDraftService, VoiceService, TenantGuard],
  exports: [AiService],
})
export class AiModule {}
