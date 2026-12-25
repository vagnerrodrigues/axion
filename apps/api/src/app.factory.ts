import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { AppModule } from "./app.module.js";
import { MAX_ATTACHMENT_BYTES } from "./desk/attachment-store.js";

export async function createApp() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ["error", "warn", "log"] });
  app.setGlobalPrefix("v1");
  // Upload de anexos chega como application/octet-stream (JSON continua com o limite padrão).
  app.useBodyParser("raw", { type: "application/octet-stream", limit: MAX_ATTACHMENT_BYTES });
  app.enableCors({
    origin: process.env.WEB_ORIGIN ?? "http://localhost:3000", credentials: true,
    allowedHeaders: ["Content-Type", "Authorization", "x-axion-csrf", "x-file-type", "x-locale"],
  });
  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.enableShutdownHooks();
  return app;
}
