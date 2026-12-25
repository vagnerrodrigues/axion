import { Body, Controller, Delete, Get, HttpCode, Logger, Param, ParseUUIDPipe, Post, Put, Res } from "@nestjs/common";
import type { Response } from "express";
import { Ctx, STAFF, Tenant, type TenantCtx } from "../../common/tenant.guard.js";
import { ZodPipe } from "../../common/zod.pipe.js";
import { AiService } from "../ai.service.js";
import { AssistantService } from "./assistant.service.js";
import { feedbackSchema, sendSchema, type AssistantEvent, type FeedbackInput, type SendInput } from "./assistant.types.js";

const uuid = new ParseUUIDPipe({ version: undefined });
const PING_MS = 15_000;

/** Rotas comuns. O papel da sessão escolhe instruções e ferramentas no serviço; cada pessoa vê só as próprias conversas (RLS). */
abstract class AssistantRoutes {
  private readonly log = new Logger("Assistant");
  constructor(protected readonly svc: AssistantService) {}

  @Get("conversations") list(@Ctx() c: TenantCtx) { return this.svc.list(c); }
  @Get("conversations/:id") get(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.get(c, id); }
  @Delete("conversations/:id") @HttpCode(204)
  async remove(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { await this.svc.remove(c, id); }

  /** "Ajudou ou não" numa resposta da própria conversa; vale a última avaliação. */
  @Put("messages/:id/feedback")
  feedback(@Ctx() c: TenantCtx, @Param("id", uuid) id: string, @Body(new ZodPipe(feedbackSchema)) body: FeedbackInput) {
    return this.svc.feedback(c, id, body);
  }

  /** Resposta em text/event-stream (eventos start, tool, text, done, error). Fechar a conexão interrompe a IA. */
  @Post("messages")
  async send(@Ctx() c: TenantCtx, @Body(new ZodPipe(sendSchema)) body: SendInput, @Res() res: Response) {
    const abort = new AbortController();
    res.on("close", () => { if (!res.writableEnded) abort.abort(); });
    const turn = await this.svc.prepare(c, body);
    // no-transform: impede o proxy de comprimir (e segurar) o fluxo.
    res.status(200).set({ "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no" });
    res.flushHeaders();
    const write = (s: string) => { if (!res.destroyed && !res.writableEnded) res.write(s); };
    const emit = (e: AssistantEvent) => write(`data: ${JSON.stringify(e)}\n\n`);
    const ping = setInterval(() => write(": ping\n\n"), PING_MS);
    try {
      await this.svc.run(c, turn, emit, abort.signal);
    } catch (e) {
      this.log.error("resposta não gravada", e instanceof Error ? e.stack : String(e));
      emit({ type: "error", code: "failed" });
    } finally {
      clearInterval(ping);
      res.end();
    }
  }
}

@Controller("ai/assistant")
@Tenant(...STAFF)
export class AssistantController extends AssistantRoutes {
  constructor(svc: AssistantService) { super(svc); }
}

/** Assistente do portal do cliente: só os chamados do próprio solicitante. */
@Controller("portal/assistant")
@Tenant("requester")
export class PortalAssistantController extends AssistantRoutes {
  constructor(svc: AssistantService, private readonly ai: AiService) { super(svc); }

  @Get("status") async status(@Ctx() c: TenantCtx) {
    const { enabled, moduleEnabled, provider, available, assistantName } = await this.ai.tenantStatus(c);
    return { enabled, moduleEnabled, provider, available, assistantName };
  }
  @Post("proposals/:id/approve") @HttpCode(200) approve(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.decide(c, id, true); }
  @Post("proposals/:id/reject") @HttpCode(200) reject(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.decide(c, id, false); }

  private async decide(c: TenantCtx, id: string, approve: boolean) {
    const { approval } = await this.ai.decide(c, id, approve);
    return { approval: { id: approval.id, status: approval.status, result: approval.result } };
  }
}
