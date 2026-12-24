import { Module } from "@nestjs/common";
import { DiscoveryModule } from "@nestjs/core";
import { AuthModule } from "../auth/auth.module.js";
import { TenantGuard } from "../common/tenant.guard.js";
import { ApiTokensController, ApiTokensService } from "./api-tokens.js";
import { OpenApiController, OpenApiService } from "./openapi.js";

@Module({ imports: [AuthModule, DiscoveryModule], controllers: [ApiTokensController, OpenApiController], providers: [ApiTokensService, OpenApiService, TenantGuard] })
export class IntegrationsModule {}
