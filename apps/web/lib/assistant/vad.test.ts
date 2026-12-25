import assert from "node:assert/strict";
import { test } from "node:test";
import { bargeIn, loudEnough, wav } from "./vad.ts";

const tone = (amp: number, n = 16000) => Float32Array.from({ length: n }, (_, i) => Math.sin(i / 5) * amp);

test("voz baixa ao fundo não passa; a sensibilidade muda o corte", () => {
  assert.ok(loudEnough(tone(0.1), "low"));
  assert.ok(!loudEnough(tone(0.01), "normal"));
  assert.ok(loudEnough(tone(0.01), "high"));
  assert.ok(!loudEnough(new Float32Array(), "high"));
});
test("só fala alta, certa e contínua interrompe a resposta", () => {
  const run = (probability: number, level: number, frames: number) => {
    let held = 0, hit = false;
    for (let i = 0; i < frames; i++) { const r = bargeIn(held, probability, level, 32, "normal"); held = r.held; hit ||= r.interrupt; }
    return hit;
  };
  assert.ok(run(0.95, 0.1, 12));
  assert.ok(!run(0.95, 0.1, 6));
  assert.ok(!run(0.7, 0.1, 40));
  assert.ok(!run(0.95, 0.02, 40));
});
test("gera WAV de 16 bits", () => {
  const out = new DataView(wav(Float32Array.from([0, 1, -1])));
  assert.equal(out.byteLength, 50);
  assert.equal(out.getInt16(46, true), 32767);
});
