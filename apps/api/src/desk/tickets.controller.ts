import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { Ctx, STAFF, Tenant, type TenantCtx } from "../common/tenant.guard.js";
import { ZodPipe } from "../common/zod.pipe.js";
import {
  createMessageSchema, createTicketSchema, createTimeEntrySchema, listTicketsSchema, updateTicketSchema,
  type CreateMessage, type CreateTicket, type CreateTimeEntry, type ListTickets, type UpdateTicket,
} from "./tickets.schemas.js";
import { TicketsService } from "./tickets.service.js";

const uuid = new ParseUUIDPipe();

@Controller("tickets")
@Tenant(...STAFF)
export class TicketsController {
  constructor(private readonly svc: TicketsService) {}

  @Get() list(@Ctx() c: TenantCtx, @Query(new ZodPipe(listTicketsSchema)) q: ListTickets) { return this.svc.list(c, q); }
  @Post() create(@Ctx() c: TenantCtx, @Body(new ZodPipe(createTicketSchema)) b: CreateTicket) { return this.svc.create(c, b); }
  @Get(":id") get(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.get(c, id); }
  @Patch(":id") update(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(updateTicketSchema)) b: UpdateTicket) { return this.svc.update(c, id, b); }
  @Post(":id/messages") message(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(createMessageSchema)) b: CreateMessage) { return this.svc.addMessage(c, id, b); }
  @Post(":id/time-entries") time(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(createTimeEntrySchema)) b: CreateTimeEntry) { return this.svc.addTime(c, id, b); }
}
