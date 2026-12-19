import { fileURLToPath } from "node:url";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import postgres from "postgres";

/** Aplica migrações SQL em ordem, uma vez cada, dentro de transação. */
export async function migrate(databaseUrl: string, dir: string, appRolePassword?: string): Promise<string[]> {
  const sql = postgres(databaseUrl, { max: 1, onnotice: () => {} });
  try {
    // Trava entre processos: CI e testes podem migrar em paralelo.
    await sql`SELECT pg_advisory_lock(727274)`;
    await sql`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`;
    const applied = new Set((await sql<{ name: string }[]>`SELECT name FROM schema_migrations`).map((r) => r.name));
    const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
    const ran: string[] = [];
    for (const file of files) {
      if (applied.has(file)) continue;
      const body = await readFile(join(dir, file), "utf8");
      await sql.begin(async (tx) => {
        await tx.unsafe(body);
        await tx`INSERT INTO schema_migrations (name) VALUES (${file})`;
      });
      ran.push(file);
    }
    // Partições mensais à frente (auditoria etc.). Idempotente: roda em todo deploy.
    const [maint] = await sql<{ fn: string | null }[]>`SELECT to_regproc('maintain_partitions')::text AS fn`;
    if (maint?.fn) await sql`SELECT maintain_partitions()`;
    if (appRolePassword) {
      // Só para desenvolvimento e CI: em produção o papel é provisionado fora daqui.
      await sql.unsafe(`ALTER ROLE axion_app LOGIN PASSWORD '${appRolePassword.replaceAll("'", "''")}'`);
    }
    await sql`SELECT pg_advisory_unlock(727274)`;
    return ran;
  } finally {
    await sql.end();
  }
}

/** Pasta das migrações SQL do pacote (funciona a partir de src/ e de dist/). */
export const migrationsDir = fileURLToPath(new URL("../migrations", import.meta.url));
