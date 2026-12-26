import type { Logger } from "@nestjs/common";
import type { Response } from "express";
import type { AssistantEvent } from "./assistant.types.js";

const PING_MS = 15_000;

/** Resposta em text/event-stream. Fechar a conexão interrompe a IA. */
export async function streamEvents(res: Response, log: Logger, run: (emit: (e: AssistantEvent) => void, signal: AbortSignal) => Promise<void>) {
  const abort = new AbortController();
  res.on("close", () => { if (!res.writableEnded) abort.abort(); });
  // no-transform: impede o proxy de comprimir (e segurar) o fluxo.
  res.status(200).set({ "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no" });
  res.flushHeaders();
  const write = (s: string) => { if (!res.destroyed && !res.writableEnded) res.write(s); };
  const emit = (e: AssistantEvent) => write(`data: ${JSON.stringify(e)}\n\n`);
  const ping = setInterval(() => write(": ping\n\n"), PING_MS);
  try {
    await run(emit, abort.signal);
  } catch (e) {
    log.error("resposta não gravada", e instanceof Error ? e.stack : String(e));
    emit({ type: "error", code: "failed" });
  } finally {
    clearInterval(ping);
    res.end();
  }
}
