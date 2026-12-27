import { geminiReady, geminiSpeak, geminiVoiceOn } from "./gemini-voice.js";
import { BadRequestException, Body, Controller, Get, Headers, HttpCode, HttpException, HttpStatus, Injectable, Logger, Post, Res, ServiceUnavailableException, ForbiddenException } from "@nestjs/common";
import type { Response } from "express";
import { z } from "zod";
import { Ctx, STAFF, Tenant, type TenantCtx } from "../common/tenant.guard.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { AiService } from "./ai.service.js";
import { LOCAL_DEFAULTS, pronounce } from "./pronounce.js";

/**
 * Voz do assistente (ADR-030): ouvir (fala -> texto) e responder (texto -> fala) em serviços do próprio servidor,
 * com API no formato OpenAI. Nenhum áudio é gravado e nada sai para fora. A voz nunca confirma ação.
 */
export const speakSchema = z.object({ text: z.string().trim().min(1).max(1500), locale: z.enum(["pt-BR", "en", "es"]).default("pt-BR") });
export const MAX_AUDIO_BYTES = 8 * 1024 * 1024;
/** A resposta é falada frase a frase, então cada uma vira várias chamadas. */
const PER_MINUTE = 150;
const TIMEOUT_MS = 60_000;
/** O primeiro uso baixa o modelo de escuta (~460 MB). */
const INSTALL_MS = 300_000;
/** Uma voz só, a mesma nos três idiomas (Supertonic 3). AI_TTS_VOICE troca; valor desconhecido é ignorado. */
const localVoice = () => /^[FM][1-5]$/.exec(process.env.AI_TTS_VOICE?.trim() ?? "")?.[0] ?? "F5";
const url = (name: "AI_STT_URL" | "AI_TTS_URL") => (process.env[name] ?? "").replace(/\/+$/, "");

@Injectable()
export class VoiceService {
  private readonly log = new Logger("Voice");
  private readonly hits = new Map<string, number[]>();
  constructor(private readonly ai: AiService) {}

  async status(c: TenantCtx) {
    const { moduleEnabled } = await this.ai.voiceTenant(c);
    return { listen: moduleEnabled && !!url("AI_STT_URL"), speak: moduleEnabled && (!!url("AI_TTS_URL") || geminiVoiceOn()), ...(geminiVoiceOn() && { premium: geminiReady() }) };
  }

  private async allow(c: TenantCtx, on: boolean) {
    const tenant = await this.ai.voiceTenant(c);
    if (!tenant.moduleEnabled) throw new ForbiddenException({ code: "module_disabled", module: "ai" });
    if (!on) throw new ServiceUnavailableException({ code: "voice_off" });
    const now = Date.now(), recent = (this.hits.get(c.identityId) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= PER_MINUTE) throw new HttpException({ code: "voice_rate" }, HttpStatus.TOO_MANY_REQUESTS);
    this.hits.set(c.identityId, [...recent, now]);
    return tenant;
  }

  private async call(target: string, init: RequestInit, install?: string) {
    try {
      const send = () => fetch(target, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
      let res = await send();
      // O speaches responde 404 enquanto o modelo não foi instalado.
      if (res.status === 404 && install) {
        await fetch(install, { method: "POST", signal: AbortSignal.timeout(INSTALL_MS) });
        res = await send();
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res;
    } catch (e) {
      this.log.warn(`serviço de voz indisponível: ${e instanceof Error ? e.message : e}`);
      throw new ServiceUnavailableException({ code: "voice_unavailable" });
    }
  }

  async transcribe(c: TenantCtx, audio: unknown, type: string, locale: string) {
    await this.allow(c, !!url("AI_STT_URL"));
    if (!Buffer.isBuffer(audio) || !audio.length || audio.length > MAX_AUDIO_BYTES) throw new BadRequestException({ code: "invalid_audio" });
    const mime = /^audio\/[\w.+-]+/.exec(type)?.[0] ?? "audio/webm";
    const form = new FormData();
    form.set("file", new Blob([new Uint8Array(audio)], { type: mime }), `fala.${mime.slice(6).replace("mpeg", "mp3")}`);
    const model = process.env.AI_STT_MODEL || "Systran/faster-whisper-small";
    form.set("model", model);
    form.set("language", locale.slice(0, 2).toLowerCase());
    form.set("response_format", "json");
    const data = (await (await this.call(`${url("AI_STT_URL")}/v1/audio/transcriptions`, { method: "POST", body: form }, `${url("AI_STT_URL")}/v1/models/${model}`)).json()) as { text?: unknown };
    return { text: typeof data.text === "string" ? data.text.trim().slice(0, 4000) : "" };
  }

  async speak(c: TenantCtx, input: z.infer<typeof speakSchema>) {
    const { pronunciations } = await this.allow(c, !!url("AI_TTS_URL") || geminiVoiceOn());
    // Um motor por vez: se falhar, não troca de voz no meio da conversa; o texto continua na tela.
    if (geminiVoiceOn()) {
      try {
        const said = pronounce(input.text, pronunciations), started = Date.now();
        const { audio, model } = await geminiSpeak(said, input.locale, c.tenantId);
        // só tamanho e tempo: o texto não vai para o log
        this.log.log(`voz do Gemini ok (${model ?? "guardada"}): ${said.length} caracteres em ${Date.now() - started} ms`);
        return { audio, type: "audio/wav" };
      } catch (e) {
        this.log.warn(`voz do Gemini indisponível: ${e instanceof Error ? e.message : e}`);
        throw new ServiceUnavailableException({ code: "voice_unavailable" });
      }
    }
    const res = await this.call(`${url("AI_TTS_URL")}/v1/audio/speech`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "supertonic-3", input: pronounce(input.text, pronunciations, input.locale === "pt-BR" ? LOCAL_DEFAULTS : []), voice: localVoice(), lang: input.locale.slice(0, 2), response_format: "wav" }),
    });
    return { audio: Buffer.from(await res.arrayBuffer()), type: "audio/wav" };
  }
}

abstract class VoiceRoutes {
  constructor(protected readonly voice: VoiceService) {}
  @Get("status") status(@Ctx() c: TenantCtx) { return this.voice.status(c); }
  @Post("transcribe") @HttpCode(200)
  transcribe(@Ctx() c: TenantCtx, @Body() audio: unknown, @Headers("x-file-type") type = "", @Headers("x-locale") locale = "pt-BR") {
    return this.voice.transcribe(c, audio, type, /^(pt-BR|en|es)$/.test(locale) ? locale : "pt-BR");
  }
  @Post("speak") @HttpCode(200)
  async speak(@Ctx() c: TenantCtx, @Body(new ZodPipe(speakSchema)) body: z.infer<typeof speakSchema>, @Res() res: Response) {
    const { audio, type } = await this.voice.speak(c, body);
    res.set({ "Content-Type": type, "Cache-Control": "no-store" }).send(audio);
  }
}

@Controller("ai/voice")
@Tenant(...STAFF)
export class VoiceController extends VoiceRoutes {
  constructor(voice: VoiceService) { super(voice); }
}

@Controller("portal/voice")
@Tenant("requester")
export class PortalVoiceController extends VoiceRoutes {
  constructor(voice: VoiceService) { super(voice); }
}
