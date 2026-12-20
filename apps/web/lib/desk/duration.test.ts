import assert from "node:assert/strict";
import { test } from "node:test";
import { formatDuration, formatTotal, parseDuration } from "./duration.ts";

test("entende os formatos usuais de tempo trabalhado", () => {
  const cases: [string, number | null][] = [
    ["1h30", 90], ["1h30min", 90], ["1h 30min", 90], ["1H30M", 90], ["1:30", 90], ["0:45", 45],
    ["2h", 120], ["1,5h", 90], ["1.5", 90], ["45min", 45], ["45m", 45], ["90", 90],
    ["", null], ["abc", null], ["0", null], ["0h", null], ["25h", null], ["1:75", null], ["-1", null],
  ];
  for (const [input, want] of cases) assert.equal(parseDuration(input), want, input);
});

test("formata minutos como horas e minutos", () => {
  assert.equal(formatDuration(90), "1h30min");
  assert.equal(formatDuration(5), "5min");
  assert.equal(formatDuration(120), "2h");
  assert.equal(formatDuration(65), "1h05min");
  assert.equal(formatTotal(0), "0h");
  assert.equal(formatTotal(1505), "25h05min");
});
