import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import { AccountModule } from "./account/account.js";
import { AuditModule } from "./audit/audit.module.js";
import { AuthModule } from "./auth/auth.module.js";
import { BusinessModule } from "./business/business.module.js";
import { AiModule } from "./ai/ai.module.js";
import { DeskModule } from "./desk/desk.module.js";
import { DbModule } from "./db/db.module.js";
import { TeamModule } from "./team/team.module.js";
import { PlatformModule } from "./platform/platform.js";
import { InsightsModule } from "./insights/insights.module.js";
import { ItsmModule } from "./itsm/itsm.module.js";
import { PortalModule } from "./portal/portal.js";
import { KbModule } from "./kb/kb.js";
import { OpsModule } from "./ops/ops.js";
import { MailSettingsModule } from "./mail/settings.js";
import { SurveysModule } from "./surveys/surveys.module.js";
import { SignModule } from "./sign/sign.module.js";
import { FlowModule } from "./flow/flow.module.js";
import { IntegrationsModule } from "./integrations/integrations.module.js";
import { HealthController } from "./health/health.controller.js";

@Module({
  imports: [
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: Number(process.env.RATE_LIMIT_PER_MIN ?? 120) }]),
    DbModule,
    AuditModule,
    AuthModule,
    AccountModule,
    BusinessModule,
    DeskModule,
    AiModule,
    FlowModule,
    IntegrationsModule,
    InsightsModule,
    ItsmModule,
    PortalModule,
    KbModule,
    OpsModule,
    TeamModule,
    PlatformModule,
    MailSettingsModule,
    SurveysModule,
    SignModule,
  ],
  controllers: [HealthController],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
