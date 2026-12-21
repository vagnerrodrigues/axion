import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { TenantGuard } from "../common/tenant.guard.js";
import { ClientsController, ContactsController, ContractsController, SlaController } from "./business.controller.js";
import { BusinessService } from "./business.service.js";
import { FinanceController, FinanceService } from "./finance.js";

@Module({
  imports: [AuthModule],
  controllers: [ClientsController, ContactsController, ContractsController, SlaController, FinanceController],
  providers: [BusinessService, FinanceService, TenantGuard],
  exports: [BusinessService, FinanceService],
})
export class BusinessModule {}
