import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put } from "@nestjs/common";
import { Ctx, MANAGERS, Roles, STAFF, Tenant, type TenantCtx } from "../common/tenant.guard.js";
import { ZodPipe } from "../common/zod.pipe.js";
import {
  categorySchema, inviteSchema, teamSchema, tenantSchema, ticketTypeSchema, updateMemberSchema,
  type CategoryInput, type Invite, type TeamInput, type TenantInput, type TicketTypeInput, type UpdateMember,
} from "./team.schemas.js";
import { TeamService } from "./team.service.js";

const uuid = new ParseUUIDPipe({ version: undefined });

@Controller()
@Tenant(...STAFF)
export class TeamController {
  constructor(private readonly svc: TeamService) {}

  @Get("tenant") tenant(@Ctx() c: TenantCtx) { return this.svc.getTenant(c); }
  @Patch("tenant") @Roles("admin")
  updateTenant(@Ctx() c: TenantCtx, @Body(new ZodPipe(tenantSchema)) b: TenantInput) { return this.svc.updateTenant(c, b); }

  @Get("people") people(@Ctx() c: TenantCtx) { return this.svc.people(c); }

  @Get("team/members") @Roles(...MANAGERS) members(@Ctx() c: TenantCtx) { return this.svc.members(c); }
  @Patch("team/members/:id") @Roles(...MANAGERS)
  updateMember(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(updateMemberSchema)) b: UpdateMember) {
    return this.svc.updateMember(c, id, b);
  }

  @Get("team/invitations") @Roles(...MANAGERS) invitations(@Ctx() c: TenantCtx) { return this.svc.invitations(c); }
  @Post("team/invitations") @Roles(...MANAGERS)
  invite(@Ctx() c: TenantCtx, @Body(new ZodPipe(inviteSchema)) b: Invite) { return this.svc.invite(c, b); }
  @Delete("team/invitations/:id") @Roles(...MANAGERS) @HttpCode(204)
  async revoke(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { await this.svc.revokeInvitation(c, id); }

  @Get("teams") teams(@Ctx() c: TenantCtx) { return this.svc.teams(c); }
  @Post("teams") @Roles(...MANAGERS, "coordinator")
  createTeam(@Ctx() c: TenantCtx, @Body(new ZodPipe(teamSchema)) b: TeamInput) { return this.svc.createTeam(c, b); }
  @Put("teams/:id") @Roles(...MANAGERS, "coordinator")
  updateTeam(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(teamSchema)) b: TeamInput) { return this.svc.updateTeam(c, id, b); }

  @Get("ticket-types") ticketTypes(@Ctx() c: TenantCtx) { return this.svc.ticketTypes(c); }
  @Post("ticket-types") @Roles(...MANAGERS, "coordinator")
  createTicketType(@Ctx() c: TenantCtx, @Body(new ZodPipe(ticketTypeSchema)) b: TicketTypeInput) { return this.svc.createTicketType(c, b); }
  @Put("ticket-types/:id") @Roles(...MANAGERS, "coordinator")
  updateTicketType(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(ticketTypeSchema)) b: TicketTypeInput) { return this.svc.updateTicketType(c, id, b); }

  @Get("categories") categories(@Ctx() c: TenantCtx) { return this.svc.categories(c); }
  @Post("categories") @Roles(...MANAGERS, "coordinator")
  createCategory(@Ctx() c: TenantCtx, @Body(new ZodPipe(categorySchema)) b: CategoryInput) { return this.svc.createCategory(c, b); }
  @Put("categories/:id") @Roles(...MANAGERS, "coordinator")
  updateCategory(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(categorySchema)) b: CategoryInput) { return this.svc.updateCategory(c, id, b); }
}
