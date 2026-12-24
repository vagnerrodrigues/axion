import assert from "node:assert/strict";
import { test } from "node:test";
import { splitError, took } from "./flow-format.ts";

test("falha de etapa: separa código fixo de detalhe variável", () => {
  assert.deepEqual(splitError("http_503"), ["http", "503"]);
  assert.deepEqual(splitError("ECONNREFUSED"), ["unreachable", "ECONNREFUSED"]);
  assert.deepEqual(splitError("ai_api_529"), ["ai_failed", "api_529"]);
  assert.deepEqual(splitError("ai_quota"), ["ai_quota", "ai_quota"]);
  assert.deepEqual(splitError("team_empty"), ["team_empty", "team_empty"]);
});

test("duração da execução usa a unidade que faz sentido e nunca é negativa", () => {
  const at = (s: number) => new Date(1_700_000_000_000 + s * 1000).toISOString();
  assert.deepEqual(took(at(0), at(12)), { unit: "second", value: 12 });
  assert.deepEqual(took(at(0), at(150)), { unit: "minute", value: 3 });
  assert.deepEqual(took(at(0), at(7200)), { unit: "hour", value: 2 });
  assert.deepEqual(took(at(0), at(345_600)), { unit: "day", value: 4 });
  assert.deepEqual(took(at(5), at(0)), { unit: "second", value: 0 });
});
