import { fileURLToPath } from "node:url";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import postgres from "postgres";

/** Aplica migrações SQL em ordem, uma vez cada, dentro de transação. */
export async function migrate(
  databaseUrl: string, dir: string, appRolePassword?: string, platformAdminEmails: string[] = [], operatorInitialPassword?: string,
): Promise<string[]> {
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
    // Operadores da plataforma: a lista do ambiente é a fonte da verdade (quem sai da lista perde o acesso).
    // Só pessoas que já têm conta entram; quem ainda não tem entra no próximo deploy.
    if (platformAdminEmails.length) {
      const emails = platformAdminEmails.map((e) => e.trim().toLowerCase()).filter(Boolean);
      // Conta master: se o e-mail ainda não tem conta e há senha inicial, cria a identidade (sem organização).
      if (operatorInitialPassword && operatorInitialPassword.length >= 12) {
        const { hash } = await import("@node-rs/argon2");
        const passwordHash = await hash(operatorInitialPassword);
        for (const email of emails) {
          await sql`INSERT INTO identities (email, name, password_hash, must_change_password) VALUES (${email}, ${"AXION Master"}, ${passwordHash}, true) ON CONFLICT DO NOTHING`;
        }
      }
      // A partir da 0011 há papéis: quem vem do ambiente é owner (source env). Operadores criados no Console (source console)
      // não são tocados aqui. Antes da 0011 a coluna não existe e todos vêm do ambiente.
      const [hasRole] = await sql<{ ok: boolean }[]>`SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'platform_admins' AND column_name = 'source') AS ok`;
      if (hasRole?.ok) {
        await sql`INSERT INTO platform_admins (identity_id, role, source) SELECT id, 'owner', 'env' FROM identities WHERE lower(email::text) = ANY(${emails})
                  ON CONFLICT (identity_id) DO UPDATE SET role = 'owner', source = 'env'`;
        await sql`DELETE FROM platform_admins p USING identities i WHERE i.id = p.identity_id AND p.source = 'env' AND NOT (lower(i.email::text) = ANY(${emails}))`;
      } else {
        await sql`INSERT INTO platform_admins (identity_id) SELECT id FROM identities WHERE lower(email::text) = ANY(${emails}) ON CONFLICT DO NOTHING`;
        await sql`DELETE FROM platform_admins p USING identities i WHERE i.id = p.identity_id AND NOT (lower(i.email::text) = ANY(${emails}))`;
      }
    }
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
