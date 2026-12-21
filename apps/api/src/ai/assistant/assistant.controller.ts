import { Body, Controller, Delete, Get, HttpCode, Logger, Param, ParseUUIDPipe, Post, Res } from "@nestjs/common";
import type { Response } from "express";
import { Ctx, STAFF, Tenant, type TenantCtx } from "../../common/tenant.guard.js";
import { ZodPipe } from "../../common/zod.pipe.js";
import { AssistantService } from "./assistant.service.js";
import { sendSchema, type AssistantEvent, type SendInput } from "./assistant.types.js";

const uuid = new ParseUUIDPipe({ version: undefined });
const PING_MS = 15_000;

/** Assistente em linguagem natural: só equipe. Cada pessoa vê apenas as próprias conversas (RLS). */
@Controller("ai/assistant")
@Tenant(...STAFF)
export class AssistantController {
  private readonly log = new Logger("Assistant");
  constructor(private readonly svc: AssistantService) {}

  @Get("conversations") list(@Ctx() c: TenantCtx) { return this.svc.list(c); }
  @Get("conversations/:id") get(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { return this.svc.get(c, id); }
  @Delete("conversations/:id") @HttpCode(204)
  async remove(@Ctx() c: TenantCtx, @Param("id", uuid) id: string) { await this.svc.remove(c, id); }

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
