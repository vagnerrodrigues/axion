import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { TenantGuard } from "../common/tenant.guard.js";
import { ClientsController, ContractsController, SlaController } from "./business.controller.js";
import { BusinessService } from "./business.service.js";

@Module({
  imports: [AuthModule],
  controllers: [ClientsController, ContractsController, SlaController],
  providers: [BusinessService, TenantGuard],
  exports: [BusinessService],
})
export class BusinessModule {}
