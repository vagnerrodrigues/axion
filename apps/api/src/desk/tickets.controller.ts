import {
  BadRequestException, Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res, StreamableFile,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { ApiScope } from "../auth/api-scope.js";
import { Ctx, STAFF, Tenant, type TenantCtx } from "../common/tenant.guard.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { MAX_ATTACHMENT_BYTES } from "./attachment-store.js";
import {
  createMessageSchema, createTicketSchema, createTimeEntrySchema, listTicketsSchema, updateTicketSchema, updateTimeEntrySchema, uploadNameSchema,
  type CreateMessage, type CreateTicket, type CreateTimeEntry, type ListTickets, type UpdateTicket, type UpdateTimeEntry,
} from "./tickets.schemas.js";
import { TicketsService } from "./tickets.service.js";

const uuid = new ParseUUIDPipe();

@Controller("tickets")
@Tenant(...STAFF)
export class TicketsController {
  constructor(private readonly svc: TicketsService) {}

  @ApiScope("tickets:read", "List tickets") @Get() list(@Ctx() c: TenantCtx, @Query(new ZodPipe(listTicketsSchema)) q: ListTickets) { return this.svc.list(c, q); }
  @ApiScope("tickets:write", "Open a ticket") @Post() create(@Ctx() c: TenantCtx, @Body(new ZodPipe(createTicketSchema)) b: CreateTicket) { return this.svc.create(c, c.apiToken ? { ...b, channel: "api" } : b); }
  @ApiScope("tickets:read", "Ticket history") @Get(":id/history") history(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.history(c, id); }
  @ApiScope("tickets:read", "Get a ticket with messages and time entries") @Get(":id") get(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.get(c, id); }
  @ApiScope("tickets:write", "Change a ticket (version is required, 409 if it is stale)") @Patch(":id") update(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(updateTicketSchema)) b: UpdateTicket) { return this.svc.update(c, id, b); }
  @ApiScope("tickets:write", "Reply or add an internal note") @Post(":id/messages") message(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(createMessageSchema)) b: CreateMessage) { return this.svc.addMessage(c, id, b); }
  @ApiScope("tickets:write", "Log time") @Post(":id/time-entries") time(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(createTimeEntrySchema)) b: CreateTimeEntry) { return this.svc.addTime(c, id, b); }
  @Patch(":id/time-entries/:entryId")
  updateTime(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Param("entryId", uuid) entryId: string, @Body(new ZodPipe(updateTimeEntrySchema)) b: UpdateTimeEntry) {
    return this.svc.updateTime(c, id, entryId, b);
  }
  @Delete(":id/time-entries/:entryId") @HttpCode(204)
  async deleteTime(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Param("entryId", uuid) entryId: string) { await this.svc.deleteTime(c, id, entryId); }

  /** Corpo bruto (application/octet-stream), nome do arquivo em ?name=. */
  @Post(":id/attachments")
  upload(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Query(new ZodPipe(uploadNameSchema)) q: { name: string },
    @Headers("x-file-type") fileType: string | undefined, @Req() req: Request) {
    const body = req.body as unknown;
    if (!Buffer.isBuffer(body)) throw new BadRequestException({ code: "expected_octet_stream" });
    if (body.length > MAX_ATTACHMENT_BYTES) throw new BadRequestException({ code: "file_too_large" });
    const type = fileType && /^[\w.+-]+\/[\w.+-]+$/.test(fileType) ? fileType : "application/octet-stream";
    return this.svc.upload(c, id, q.name, type, body);
  }

  @Get(":id/attachments/:attachmentId")
  async download(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Param("attachmentId", uuid) aid: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.svc.download(c, id, aid);
    // Sempre como download: nada enviado por terceiros é renderizado na origem da aplicação.
    res.set({
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(f.fileName)}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    });
    return new StreamableFile(f.data);
  }
}
