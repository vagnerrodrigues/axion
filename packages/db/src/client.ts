import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import * as schema from "./schema.js";

export type Db = PostgresJsDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export interface DbContext {
  /** Tenant ativo. Sem ele, as tabelas com RLS não devolvem nada. */
  tenantId?: string | null;
  /** Identidade autenticada: libera ver os próprios vínculos em outros tenants. */
  identityId?: string | null;
}

export interface DbOptions {
  /** Conexões por processo. Some com o nº de réplicas da API: fique abaixo do max_connections. */
  max?: number;
  /** false quando passar pelo PgBouncer em modo transaction (sem prepared statements nomeados). */
  prepare?: boolean;
  /** Aparece em pg_stat_activity: separa api, worker, migrate na hora de investigar. */
  applicationName?: string;
}

/** Lê as opções de pool das variáveis de ambiente (ver .env.example). */
export function dbOptionsFromEnv(env: NodeJS.ProcessEnv = process.env, applicationName = "axion"): DbOptions {
  return {
    max: env.DB_POOL_MAX ? Number(env.DB_POOL_MAX) : undefined,
    prepare: env.DB_PREPARE ? env.DB_PREPARE !== "false" : undefined,
    applicationName,
  };
}

export function createDb(url: string, options: DbOptions = {}) {
  const client = postgres(url, {
    max: options.max ?? 10,
    prepare: options.prepare ?? true,
    idle_timeout: 60,
    max_lifetime: 60 * 30,
    connect_timeout: 10,
    onnotice: () => {},
    // Só application_name: o PgBouncer recusa outros parâmetros de conexão. Limites como
    // statement_timeout ficam no papel axion_app (migração 0002), valendo com ou sem pool.
    connection: { application_name: options.applicationName ?? "axion" },
  });
  const db = drizzle(client, { schema });
  return { db, close: () => client.end() };
}

/**
 * Roda `fn` numa transação com o contexto de tenant/identidade aplicado.
 * Todo acesso a dados de tenant DEVE passar por aqui: é o que faz a RLS valer.
 */
export async function withContext<T>(db: Db, ctx: DbContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.tenant_id', ${ctx.tenantId ?? ""}, true),
                                set_config('app.identity_id', ${ctx.identityId ?? ""}, true)`);
    return fn(tx);
  });
}
