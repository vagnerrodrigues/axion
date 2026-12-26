import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Os testes usam o build em dist/ porque o Nest depende de emitDecoratorMetadata.
    include: ["test/**/*.test.ts"],
    globalSetup: ["./test/global-setup.ts"],
    fileParallelism: false,
    env: {
      DATABASE_URL: process.env.DATABASE_URL ?? "postgres://axion_owner:axion_owner@localhost:5432/axion",
      DATABASE_APP_URL: process.env.DATABASE_APP_URL ?? "postgres://axion_app:axion_app@localhost:5432/axion",
      RATE_LIMIT_PER_MIN: "10000",
      AUTH_RATE_LIMIT_PER_MIN: "10000",
      PUBLIC_RATE_LIMIT_PER_MIN: "10000",
      SIGNUP_MODE: "open",
      PLATFORM_REQUIRE_MFA: "false",
      AI_PROVIDER: "mock",
      // A fila da triagem automática é exercitada chamando AiWorker.runOnce.
      AI_WORKER: "off",
      // Idem para a fila de fluxos (FlowWorker.runOnce e sweep).
      FLOW_WORKER: "off",
      // Sem rede nos testes: o coletor da SEFAZ é exercitado chamando pollOnce com HTML de fixture.
      SEFAZ_MONITOR: "off",
      // A fila de indexação é exercitada chamando runOnce; kb-search.e2e liga EMBEDDINGS_URL num servidor de teste.
      KB_INDEXER: "off",
      // Idem para a extração de documentos (KbDocumentWorker.runOnce).
      DOC_WORKER: "off",
      // A fila de e-mail é exercitada chamando MailWorker.runOnce.
      MAIL_WORKER: "off",
      // Chave só de teste (32 bytes em hex). Produção gera a própria.
      APP_ENCRYPTION_KEY: "0f".repeat(32),
    },
  },
});
