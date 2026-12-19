import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { AppModule } from "./app.module.js";

export async function createApp() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ["error", "warn", "log"] });
  app.setGlobalPrefix("v1");
  app.enableCors({
    origin: process.env.WEB_ORIGIN ?? "http://localhost:3000", credentials: true,
    allowedHeaders: ["Content-Type", "Authorization", "x-axion-csrf"],
  });
  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.enableShutdownHooks();
  return app;
}
