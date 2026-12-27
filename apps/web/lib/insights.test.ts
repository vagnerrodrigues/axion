import assert from "node:assert/strict";
import { test } from "node:test";
import { duration, formatValue, periodReady, queryOf, toCsv } from "./insights.ts";

test("consulta leva só o que vale", () => {
  assert.equal(queryOf({ period: "30d", from: "2026-01-01", teamId: "" }, "opened", null), "period=30d&metric=opened");
  assert.equal(queryOf({ period: "custom", from: "2026-01-01", to: "2026-01-31" }, "opened", "day"), "period=custom&from=2026-01-01&to=2026-01-31&metric=opened&groupBy=day");
  assert.equal(periodReady({ period: "custom", from: "2026-02-01", to: "2026-01-01" }), false);
});

test("formatação", () => {
  assert.equal(duration(45), "45min");
  assert.equal(duration(125), "2h 5min");
  assert.equal(duration(1500), "1d 1h");
  assert.equal(formatValue(null, "count", "pt-BR"), "—");
  assert.equal(formatValue(92.5, "percent", "pt-BR"), "92,5%");
  assert.equal(formatValue(30, "nps", "en"), "+30");
});

test("CSV não vira fórmula", () => {
  assert.equal(toCsv(["a"], [["=1+1"], ["x;y"], [-5]]), "a\n'=1+1\n\"x;y\"\n-5");
});
