import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { TenantGuard } from "../common/tenant.guard.js";
import { GovernanceController, GovernanceService } from "./governance.js";
import { TeamController } from "./team.controller.js";
import { TeamService } from "./team.service.js";

@Module({ imports: [AuthModule], controllers: [TeamController, GovernanceController], providers: [TeamService, GovernanceService, TenantGuard], exports: [TeamService] })
export class TeamModule {}
