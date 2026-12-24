import { Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { z } from "zod";
import { FLOW_LOCALES, type FlowLocale } from "@axion/flow";
import { ApiScope } from "../auth/api-scope.js";
import { Ctx, Roles, STAFF, Tenant, type TenantCtx } from "../common/tenant.guard.js";
import { ZodPipe } from "../common/zod.pipe.js";
import {
  completeSchema, createFlowSchema, FlowService, instancesSchema, publishSchema, runSchema, tasksSchema, updateFlowSchema, validateSchema,
  type CompleteTask, type CreateFlow, type InstancesFilter, type TasksFilter, type UpdateFlow,
} from "./flow.service.js";

const uuid = new ParseUUIDPipe({ version: undefined });
const localeSchema = z.object({ locale: z.enum(FLOW_LOCALES).default("pt-BR") });

/** Equipe acompanha execuções e faz as tarefas; desenhar, publicar, cancelar e reprocessar é da gestão. */
@Controller("flows")
@Tenant(...STAFF)
export class FlowController {
  constructor(private readonly svc: FlowService) {}

  @ApiScope("flows:read", "List flows") @Get() list(@Ctx() c: TenantCtx) { return this.svc.list(c); }
  @Get("templates") templates(@Query(new ZodPipe(localeSchema)) q: { locale: FlowLocale }) { return this.svc.templates(q.locale); }
  @ApiScope("flows:read", "List runs") @Get("instances") instances(@Ctx() c: TenantCtx, @Query(new ZodPipe(instancesSchema)) q: InstancesFilter) { return this.svc.instances(c, q); }
  @ApiScope("flows:read", "Get a run with its steps") @Get("instances/:id") instance(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.instance(c, id); }
  @ApiScope("flows:read", "List open flow tasks") @Get("tasks") tasks(@Ctx() c: TenantCtx, @Query(new ZodPipe(tasksSchema)) q: TasksFilter) { return this.svc.tasks(c, q); }
  @ApiScope("flows:run", "Complete a flow task") @Post("tasks/:id/complete") @HttpCode(200)
  completeTask(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(completeSchema)) b: CompleteTask) { return this.svc.completeTask(c, id, b); }

  @Post() @Roles("admin", "manager") create(@Ctx() c: TenantCtx, @Body(new ZodPipe(createFlowSchema)) b: CreateFlow) { return this.svc.create(c, b); }
  @Post("validate") @HttpCode(200) @Roles("admin", "manager") validate(@Ctx() c: TenantCtx, @Body(new ZodPipe(validateSchema)) b: { xml: string }) { return this.svc.validate(c, b.xml); }
  @Post("instances/:id/cancel") @HttpCode(200) @Roles("admin", "manager") cancel(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.cancel(c, id); }
  @Post("instances/:id/retry") @HttpCode(200) @Roles("admin", "manager") retry(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.retry(c, id); }

  @Get(":id") get(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.get(c, id); }
  @Patch(":id") @Roles("admin", "manager") update(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(updateFlowSchema)) b: UpdateFlow) { return this.svc.update(c, id, b); }
  @Post(":id/publish") @HttpCode(200) @Roles("admin", "manager") publish(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(publishSchema)) b: { rev: number }) { return this.svc.publish(c, id, b.rev); }
  @Post(":id/pause") @HttpCode(200) @Roles("admin", "manager") pause(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.setStatus(c, id, "paused"); }
  @Post(":id/resume") @HttpCode(200) @Roles("admin", "manager") resume(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.setStatus(c, id, "active"); }
  @Delete(":id") @HttpCode(200) @Roles("admin", "manager") archive(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.setStatus(c, id, "archived"); }
  @Post(":id/versions/:version/restore") @HttpCode(200) @Roles("admin", "manager")
  restore(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Param("version", ParseIntPipe) v: number) { return this.svc.restore(c, id, v); }
  @ApiScope("flows:run", "Run a flow on a ticket") @Post(":id/run") run(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(runSchema)) b: { ticketId: string }) { return this.svc.run(c, id, b.ticketId); }
}
