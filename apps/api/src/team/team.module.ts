import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { TenantGuard } from "../common/tenant.guard.js";
import { TeamController } from "./team.controller.js";
import { TeamService } from "./team.service.js";

@Module({ imports: [AuthModule], controllers: [TeamController], providers: [TeamService, TenantGuard] })
export class TeamModule {}
