import { BadRequestException, Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Query, Req, Res, StreamableFile } from "@nestjs/common";
import type { Request, Response } from "express";
import { z } from "zod";
import { FLOW_KINDS, FLOW_LOCALES, type FlowKind, type FlowLocale } from "@axion/flow";
import { ApiScope } from "../auth/api-scope.js";
import { Ctx, Roles, STAFF, Tenant, type TenantCtx } from "../common/tenant.guard.js";
import { MAX_ATTACHMENT_BYTES } from "../desk/attachment-store.js";
import { ZodPipe } from "../common/zod.pipe.js";
import {
  completeSchema, createFlowSchema, FlowService, instancesSchema, listSchema, startSchema, publishSchema, reassignSchema, runSchema, tasksSchema, updateFlowSchema, validateSchema,
  type CompleteTask, type CreateFlow, type InstancesFilter, type ReassignTask, type TasksFilter, type UpdateFlow,
} from "./flow.service.js";
import { FlowInsights, insightsSchema } from "./flow.insights.js";

const uuid = new ParseUUIDPipe({ version: undefined });
const localeSchema = z.object({ locale: z.enum(FLOW_LOCALES).default("pt-BR"), kind: z.enum(FLOW_KINDS).optional() });

const fileSchema = z.object({ name: z.string().trim().min(1).max(300) });

/** Equipe acompanha execuções e faz as tarefas; desenhar, publicar, cancelar e reprocessar é da gestão. */
@Controller("flows")
@Tenant(...STAFF)
export class FlowController {
  constructor(private readonly svc: FlowService, private readonly insights: FlowInsights) {}

  @ApiScope("flows:read", "List flows") @Get() list(@Ctx() c: TenantCtx, @Query(new ZodPipe(listSchema)) q: { kind?: FlowKind }) { return this.svc.list(c, q.kind); }
  @Get("templates") templates(@Query(new ZodPipe(localeSchema)) q: { locale: FlowLocale; kind?: FlowKind }) { return this.svc.templates(q.locale, q.kind); }
  /** Tempos e gargalos dos processos. Mostra quem está com o quê, então é de quem distribui o trabalho. */
  @ApiScope("flows:read", "Process times and bottlenecks") @Get("insights") @Roles("admin", "manager", "coordinator")
  overview(@Ctx() c: TenantCtx, @Query(new ZodPipe(insightsSchema)) q: { days: number }) { return this.insights.overview(c, q.days); }
  @ApiScope("flows:read", "Times and bottlenecks of one process") @Get(":id/insights") @Roles("admin", "manager", "coordinator")
  processInsights(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Query(new ZodPipe(insightsSchema)) q: { days: number }) { return this.insights.detail(c, id, q.days); }
  @ApiScope("flows:read", "List runs") @Get("instances") instances(@Ctx() c: TenantCtx, @Query(new ZodPipe(instancesSchema)) q: InstancesFilter) { return this.svc.instances(c, q); }
  @ApiScope("flows:read", "Get a run with its steps") @Get("instances/:id") instance(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.instance(c, id); }
  @ApiScope("flows:read", "List open flow tasks") @Get("tasks") tasks(@Ctx() c: TenantCtx, @Query(new ZodPipe(tasksSchema)) q: TasksFilter) { return this.svc.tasks(c, q); }
  @ApiScope("flows:read", "Get an open task with its form and the case data") @Get("tasks/:id") task(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.task(c, id); }
  @ApiScope("flows:run", "Complete a flow task") @Post("tasks/:id/complete") @HttpCode(200)
  completeTask(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(completeSchema)) b: CompleteTask) { return this.svc.completeTask(c, id, b); }

  @ApiScope("flows:run", "Reassign a flow task") @Post("tasks/:id/reassign") @HttpCode(200)
  reassign(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(reassignSchema)) b: ReassignTask) { return this.svc.reassign(c, id, b); }

  /** Corpo bruto (application/octet-stream), nome em ?name=. O id devolvido vai no campo de arquivo do formulário. */
  @ApiScope("flows:run", "Upload a file for a process form") @Post("files")
  upload(@Ctx() c: TenantCtx, @Query(new ZodPipe(fileSchema)) q: { name: string }, @Headers("x-file-type") type: string | undefined, @Req() req: Request) {
    const body = req.body as unknown;
    if (!Buffer.isBuffer(body)) throw new BadRequestException({ code: "expected_octet_stream" });
    if (body.length > MAX_ATTACHMENT_BYTES) throw new BadRequestException({ code: "file_too_large" });
    return this.svc.upload(c, q.name, type && type.length <= 200 && /^[\w.+-]+\/[\w.+-]+$/.test(type) ? type : "application/octet-stream", body);
  }
  @ApiScope("flows:read", "Download a file from a process") @Get("files/:id")
  async download(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.svc.download(c, id);
    // Sempre como download: nada enviado por alguém é aberto na origem da aplicação.
    res.set({ "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(f.fileName)}`, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store" });
    return new StreamableFile(f.data);
  }

  @Post() @Roles("admin", "manager") create(@Ctx() c: TenantCtx, @Body(new ZodPipe(createFlowSchema)) b: CreateFlow) { return this.svc.create(c, b); }
  @Post("validate") @HttpCode(200) @Roles("admin", "manager") validate(@Ctx() c: TenantCtx, @Body(new ZodPipe(validateSchema)) b: { xml: string; kind?: FlowKind }) { return this.svc.validate(c, b.xml, b.kind); }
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
  @Get(":id/contract") @Roles("admin", "manager") contract(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.contract(c, id); }
  @ApiScope("flows:read", "Get the start form of a process") @Get(":id/start") startForm(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.startForm(c, id); }
  @ApiScope("flows:run", "Start a process with its form filled in") @Post(":id/start") start(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(startSchema)) b: { data: Record<string, unknown> }) { return this.svc.start(c, id, b.data); }
  @ApiScope("flows:run", "Run a flow on a ticket") @Post(":id/run") run(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(runSchema)) b: { ticketId: string }) { return this.svc.run(c, id, b.ticketId); }
}
