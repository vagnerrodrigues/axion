import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query } from "@nestjs/common";
import { z } from "zod";
import { Ctx, MANAGERS, Roles, STAFF, Tenant, type TenantCtx } from "../common/tenant.guard.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { dashboardSchema, dataSchema, defaultRolesSchema, type DashboardInput, type DataQuery } from "./dashboards.schemas.js";
import { DashboardsService } from "./dashboards.service.js";

const copySchema = z.object({ name: z.string().trim().min(1).max(80) });

@Controller("dashboards")
@Tenant(...STAFF)
export class DashboardsController {
  constructor(private readonly svc: DashboardsService) {}

  @Get() list(@Ctx() c: TenantCtx) { return this.svc.list(c); }
  @Get("catalog") catalog(@Ctx() c: TenantCtx) { return this.svc.catalog(c); }
  @Get("data") data(@Ctx() c: TenantCtx, @Query(new ZodPipe(dataSchema)) q: DataQuery) { return this.svc.data(c, q); }
  @Get(":id") get(@Ctx() c: TenantCtx, @Param("id") id: string) { return this.svc.get(c, id); }

  @Post() create(@Ctx() c: TenantCtx, @Body(new ZodPipe(dashboardSchema)) b: DashboardInput) { return this.svc.create(c, b); }
  @Put(":id") update(@Ctx() c: TenantCtx, @Param("id") id: string, @Body(new ZodPipe(dashboardSchema)) b: DashboardInput) { return this.svc.update(c, id, b); }
  @Delete(":id") @HttpCode(204) remove(@Ctx() c: TenantCtx, @Param("id") id: string) { return this.svc.remove(c, id); }
  @Post(":id/duplicate") duplicate(@Ctx() c: TenantCtx, @Param("id") id: string, @Body(new ZodPipe(copySchema)) b: { name: string }) { return this.svc.duplicate(c, id, b.name); }
  @Put(":id/default") @Roles(...MANAGERS)
  setDefault(@Ctx() c: TenantCtx, @Param("id") id: string, @Body(new ZodPipe(defaultRolesSchema)) b: z.infer<typeof defaultRolesSchema>) { return this.svc.setDefault(c, id, b.roles); }
}
