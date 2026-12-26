import assert from "node:assert/strict";
import { test } from "node:test";
import { LAND_B64, LAND_H, LAND_W } from "./livia/land.ts";
import { approach, follow, frame, LOOKS, quality, type GlobeState } from "./livia/state.ts";

const run = (state: GlobeState, seconds: number, look = { ...LOOKS.idle }) => {
  for (let i = 0; i < seconds * 30; i++) approach(look, state, 1 / 30);
  return look;
};

test("cada estado muda o globo de um jeito próprio e a troca é gradual", () => {
  const step = approach({ ...LOOKS.idle }, "processing", 1 / 30);
  assert.ok(step.orbit > LOOKS.idle.orbit && step.orbit < LOOKS.processing.orbit / 2);
  const busy = run("processing", 3);
  assert.ok(busy.orbit > 1.8 && busy.converge > 0.95 && busy.scan > 0.95);
  assert.ok(run("executing", 3).links > 0.95);
  assert.ok(run("speaking", 3).waves > 0.95);
  assert.ok(run("listening", 3).ripple > 0.95);
});

test("inativo continua se movendo, só que mais lento e mais fraco", () => {
  assert.ok(LOOKS.idle.spin > 0 && LOOKS.idle.orbit > 0);
  assert.ok(LOOKS.idle.bright < LOOKS.listening.bright);
});

test("movimento reduzido troca de estado na hora", () => {
  assert.deepEqual(approach({ ...LOOKS.idle }, "speaking", 0, true), LOOKS.speaking);
});

test("o brilho segue o áudio real; sem áudio não finge sincronia", () => {
  const voice = { level: 0, low: 0, mid: 0, high: 0 };
  for (let i = 0; i < 15; i++) follow(voice, { level: 0.8, low: 0.9, mid: 0.6, high: 0.2 }, "speaking", i / 30, 1 / 30);
  assert.ok(voice.level > 0.7 && voice.low > voice.high);
  for (let i = 0; i < 45; i++) follow(voice, { level: 0, low: 0, mid: 0, high: 0 }, "speaking", i / 30, 1 / 30);
  assert.ok(voice.level < 0.02, "silêncio real apaga a reação");

  const soft = { level: 0, low: 0, mid: 0, high: 0 }, seen: number[] = [];
  for (let i = 0; i < 300; i++) seen.push(follow(soft, null, "speaking", i / 30, 1 / 30).level);
  assert.ok(Math.max(...seen.slice(60)) < 0.3 && Math.min(...seen.slice(60)) > 0.14, "respiração suave e constante");
  for (let i = 0; i < 60; i++) follow(soft, null, "idle", i / 30, 1 / 30);
  assert.ok(soft.level < 0.01);
});

test("aparelhos modestos recebem a versão leve", () => {
  assert.equal(quality({ cores: 12, memory: 8, width: 1600 }), "high");
  assert.equal(quality({ cores: 4, width: 1600 }), "low");
  assert.equal(quality({ cores: 8, touch: true, width: 390 }), "low");
  assert.equal(quality({ cores: 12, width: 1600, renderer: "Google SwiftShader" }), "low");
});

test("o enquadramento respeita os controles e simplifica em palco baixo", () => {
  const call = frame({ width: 1200, height: 900, top: 56, bottom: 160 });
  assert.ok(call.base && call.shift < 0);
  assert.ok(4.5 / call.unit <= 1200 && 3.55 / call.unit <= 900 - 56 - 160 + 0.01);
  assert.equal(frame({ width: 430, height: 144, top: 0, bottom: 0 }).base, false);
});

test("a máscara dos continentes tem terra e mar onde deveria", () => {
  const bits = Buffer.from(LAND_B64, "base64");
  const land = (lat: number, lon: number) => {
    const k = Math.floor(((90 - lat) / 180) * LAND_H) * LAND_W + Math.floor(((lon + 180) / 360) * LAND_W);
    return !!(bits[k >> 3]! & (1 << (k & 7)));
  };
  assert.ok(land(-15.8, -47.9), "Brasília");
  assert.ok(land(48.8, 2.35), "Paris");
  assert.ok(!land(0, -30), "Atlântico");
});
