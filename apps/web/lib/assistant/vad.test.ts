import assert from "node:assert/strict";
import { test } from "node:test";
import { vadStart, vadStep, type Vad, type VadAction } from "./vad.ts";

/** Alimenta trechos [volume, ms] em passos de 50 ms e devolve as ações que saíram. */
function run(mode: "listen" | "speaking", parts: [number, number][]) {
  let s: Vad = vadStart();
  const out: VadAction[] = [];
  for (const [level, ms] of parts) for (let t = 0; t < ms; t += 50) {
    const r = vadStep(s, level, 50, mode);
    s = r.state;
    if (r.action !== "none") out.push(r.action);
  }
  return out;
}

test("fala seguida de silêncio vira uma frase", () => {
  assert.deepEqual(run("listen", [[0, 500], [0.3, 900], [0, 600], [0.3, 500], [0, 1300]]), ["emit"]);
});
test("estalo e silêncio longo são descartados", () => {
  assert.deepEqual(run("listen", [[0.5, 100], [0, 1300]]), ["discard"]);
  assert.deepEqual(run("listen", [[0, 8100]]), ["discard"]);
});
test("enquanto ela fala, só voz alta e contínua interrompe", () => {
  assert.equal(run("speaking", [[0.1, 2000]]).length, 0);
  assert.equal(run("speaking", [[0.3, 200], [0, 100], [0.3, 200]]).length, 0);
  assert.equal(run("speaking", [[0.3, 400]])[0], "interrupt");
});
