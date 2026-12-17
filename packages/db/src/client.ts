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

export function createDb(url: string, options: { max?: number } = {}) {
  const client = postgres(url, { max: options.max ?? 10, onnotice: () => {} });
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
