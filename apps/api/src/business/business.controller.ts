import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { ApiScope } from "../auth/api-scope.js";
import { Ctx, MANAGERS, Roles, STAFF, Tenant, type TenantCtx } from "../common/tenant.guard.js";
import { ZodPipe } from "../common/zod.pipe.js";
import {
  createClientSchema, createContactSchema, linkRequesterSchema, listContactsSchema, updateContactSchema, createContractSchema, createSlaPolicySchema, standardSlaSchema, updateSlaPolicySchema, updateClientSchema, updateContractSchema,
  type CreateClient, type CreateContact, type LinkRequester, type ListContacts, type UpdateContact, type CreateContract, type CreateSlaPolicy, type StandardSla, type UpdateSlaPolicy, type UpdateClient, type UpdateContract,
} from "./business.schemas.js";
import { BusinessService } from "./business.service.js";

const uuid = new ParseUUIDPipe({ version: undefined });

@Controller("clients")
@Tenant(...STAFF)
export class ClientsController {
  constructor(private readonly svc: BusinessService) {}

  @ApiScope("clients:read", "List companies") @Get() list(@Ctx() c: TenantCtx, @Query("q") q?: string) { return this.svc.listClients(c, q?.slice(0, 100)); }
  @Post() @Roles(...MANAGERS, "coordinator")
  create(@Ctx() c: TenantCtx, @Body(new ZodPipe(createClientSchema)) b: CreateClient) { return this.svc.createClient(c, b); }
  @ApiScope("clients:read", "Get a company") @Get(":id") get(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.getClient(c, id); }
  @Patch(":id") @Roles(...MANAGERS, "coordinator")
  update(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(updateClientSchema)) b: UpdateClient) { return this.svc.updateClient(c, id, b); }
  @Post(":id/contacts")
  contact(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(createContactSchema)) b: CreateContact) { return this.svc.createContact(c, id, b); }
}

/** Pessoas das empresas clientes (solicitantes e contatos). */
@Controller("contacts")
@Tenant(...STAFF)
export class ContactsController {
  constructor(private readonly svc: BusinessService) {}

  @ApiScope("clients:read", "List people of the companies") @Get() list(@Ctx() c: TenantCtx, @Query(new ZodPipe(listContactsSchema)) q: ListContacts) { return this.svc.listContacts(c, q); }
  /** Solicitantes com conta e sem empresa (convidados sem passar pelo cadastro da pessoa). */
  @Get("unlinked") @Roles(...MANAGERS, "coordinator")
  unlinked(@Ctx() c: TenantCtx) { return this.svc.unlinkedRequesters(c); }
  @Post("link") @Roles(...MANAGERS, "coordinator")
  link(@Ctx() c: TenantCtx, @Body(new ZodPipe(linkRequesterSchema)) b: LinkRequester) { return this.svc.linkRequester(c, b); }
  @ApiScope("clients:read", "Get a person") @Get(":id") get(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.getContact(c, id); }
  @Patch(":id")
  update(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(updateContactSchema)) b: UpdateContact) { return this.svc.updateContact(c, id, b); }
  /** Portal do cliente: link de convite (a pessoa cria a senha) e retirada do acesso. */
  @Post(":id/portal-invite") @Roles(...MANAGERS, "coordinator")
  invitePortal(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.invitePortal(c, id); }
  @Delete(":id/portal-access") @Roles(...MANAGERS, "coordinator")
  revokePortal(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.revokePortal(c, id); }
}

@Controller("contracts")
@Tenant(...STAFF)
export class ContractsController {
  constructor(private readonly svc: BusinessService) {}

  @Get() list(@Ctx() c: TenantCtx, @Query("clientId") clientId?: string) { return this.svc.listContracts(c, clientId); }
  @Post() @Roles(...MANAGERS)
  create(@Ctx() c: TenantCtx, @Body(new ZodPipe(createContractSchema)) b: CreateContract) { return this.svc.createContract(c, b); }
  @Patch(":id") @Roles(...MANAGERS)
  update(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(updateContractSchema)) b: UpdateContract) { return this.svc.updateContract(c, id, b); }
  @Get(":id/usage") usage(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.contractUsage(c, id); }
}

@Controller("sla-policies")
@Tenant(...STAFF)
export class SlaController {
  constructor(private readonly svc: BusinessService) {}

  @Get() list(@Ctx() c: TenantCtx) { return this.svc.listSlaPolicies(c); }
  @Post() @Roles(...MANAGERS)
  create(@Ctx() c: TenantCtx, @Body(new ZodPipe(createSlaPolicySchema)) b: CreateSlaPolicy) { return this.svc.createSlaPolicy(c, b); }
  @Patch(":id") @Roles(...MANAGERS)
  update(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(updateSlaPolicySchema)) b: UpdateSlaPolicy) { return this.svc.updateSlaPolicy(c, id, b); }
  @Post("standard") @Roles(...MANAGERS)
  standard(@Ctx() c: TenantCtx, @Body(new ZodPipe(standardSlaSchema)) b: StandardSla) { return this.svc.createStandardSla(c, b.locale); }
}
