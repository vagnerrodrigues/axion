import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { TenantGuard } from "../common/tenant.guard.js";
import { DeskModule } from "../desk/desk.module.js";
import { ApprovalsController, CatalogController, CatalogService } from "./catalog.js";
import { ChangesController, ChangesService, ReleasesController } from "./changes.js";
import { ProblemsController, ProblemsService } from "./problems.js";

/** ITSM: catálogo/requisições com aprovação, problemas, mudanças e releases. */
@Module({
  imports: [AuthModule, DeskModule],
  controllers: [CatalogController, ApprovalsController, ProblemsController, ChangesController, ReleasesController],
  providers: [CatalogService, ProblemsService, ChangesService, TenantGuard],
  exports: [CatalogService, ProblemsService, ChangesService],
})
export class ItsmModule {}
