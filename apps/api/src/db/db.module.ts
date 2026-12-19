import { Global, Inject, Module, type OnApplicationShutdown } from "@nestjs/common";
import { createDb, dbOptionsFromEnv, type Db } from "@axion/db";

export const DB = Symbol("DB");
export const InjectDb = () => Inject(DB);

const DB_CLOSE = Symbol("DB_CLOSE");

@Global()
@Module({
  providers: [
    {
      provide: DB_CLOSE,
      useFactory: () => {
        const url = process.env.DATABASE_APP_URL;
        if (!url) throw new Error("DATABASE_APP_URL não definido");
        return createDb(url, dbOptionsFromEnv(process.env, "axion-api"));
      },
    },
    { provide: DB, useFactory: (h: { db: Db }) => h.db, inject: [DB_CLOSE] },
  ],
  exports: [DB],
})
export class DbModule implements OnApplicationShutdown {
  constructor(@Inject(DB_CLOSE) private readonly handle: { close: () => Promise<void> }) {}
  async onApplicationShutdown() {
    await this.handle.close();
  }
}
