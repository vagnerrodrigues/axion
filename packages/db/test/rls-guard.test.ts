import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";
import { OWNER_URL } from "./env.js";

// Guarda de arquitetura: qualquer tabela nova com tenant_id precisa de RLS habilitada,
// forçada e com ao menos uma política. Este teste quebra o CI se alguém esquecer.
const sql = postgres(OWNER_URL, { max: 1 });
afterAll(() => sql.end());

describe("RLS guard", () => {
  it("toda tabela com tenant_id tem RLS enabled + forced + política", async () => {
    const rows = await sql<{ table: string; rls: boolean; forced: boolean; policies: number }[]>`
      SELECT c.relname AS table, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
             (SELECT count(*)::int FROM pg_policies p WHERE p.tablename = c.relname) AS policies
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
      WHERE c.relkind IN ('r', 'p')  -- 'p' = tabela particionada (as partições também são checadas)
        AND (EXISTS (SELECT 1 FROM information_schema.columns col
                     WHERE col.table_schema = 'public' AND col.table_name = c.relname AND col.column_name = 'tenant_id')
             OR c.relname = 'tenants')
        AND c.relname <> 'sessions'`;
    expect(rows.length).toBeGreaterThan(0);
    const broken = rows.filter((r) => !r.rls || !r.forced || r.policies === 0).map((r) => r.table);
    expect(broken).toEqual([]);
  });

  it("o papel da aplicação não ignora RLS", async () => {
    const [role] = await sql<{ rolbypassrls: boolean; rolsuper: boolean }[]>`
      SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = 'axion_app'`;
    expect(role).toEqual({ rolbypassrls: false, rolsuper: false });
  });
});
