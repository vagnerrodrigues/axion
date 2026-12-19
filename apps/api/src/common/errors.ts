import { ConflictException, NotFoundException } from "@nestjs/common";

export const notFound = (what: string) => new NotFoundException({ code: "not_found", resource: what });

/** Converte erros conhecidos do Postgres (vindos dentro de `cause` no Drizzle) em respostas HTTP. */
export function mapDbError(e: unknown): never {
  const err = e as { cause?: { code?: string; constraint_name?: string }; code?: string };
  const code = err.cause?.code ?? err.code;
  if (code === "23505") throw new ConflictException({ code: "duplicate", constraint: err.cause?.constraint_name });
  if (code === "AXP01") throw new ConflictException({ code: "period_closed" });
  if (code === "23503") throw new ConflictException({ code: "invalid_reference", constraint: err.cause?.constraint_name });
  throw e;
}

export const pick = <T extends object, K extends keyof T>(o: T, keys: readonly K[]): Pick<T, K> =>
  Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]])) as Pick<T, K>;
