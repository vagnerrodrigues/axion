import assert from "node:assert/strict";
import { test } from "node:test";
import { createBehavior, framing, type CharacterState, type Pose } from "./behavior.ts";

function run(state: CharacterState, seconds: number, level = 0, still = false) {
  let seed = 7;
  const step = createBehavior(() => (seed = (seed * 48271) % 2147483647) / 2147483647);
  const poses: Pose[] = [];
  for (let i = 0; i < seconds * 30; i++) poses.push(step({ state, time: i / 30, dt: 1 / 30, level, pointer: null, still }));
  return poses;
}

test("pisca em intervalos irregulares e fica de olhos abertos", () => {
  const shut = run("idle", 30).map((p) => p.face.eyeBlink_L! > 0.9);
  const starts = shut.flatMap((s, i) => (s && !shut[i - 1] ? [i] : []));
  assert.ok(starts.length >= 4);
  assert.ok(new Set(starts.slice(1).map((v, i) => v - starts[i]!)).size > 1);
  assert.ok(shut.filter(Boolean).length / shut.length < 0.1);
});
test("a boca só abre falando, pelo volume", () => {
  assert.ok(run("speaking", 1, 0.35).at(-1)!.face.jawOpen! > 0.2);
  assert.equal(run("speaking", 1, 0).at(-1)!.face.jawOpen, 0);
  assert.equal(run("listening", 1, 0.35).at(-1)!.face.jawOpen, 0);
});
test("cada estado muda olhar, cabeça e aros", () => {
  assert.ok(run("thinking", 2).at(-1)!.gaze[0] < -0.4);
  assert.ok(run("listening", 2).at(-1)!.head[2] > 0.03);
  assert.ok(run("listening", 2).at(-1)!.rings > run("idle", 2).at(-1)!.rings);
});
test("movimento reduzido: sem piscada, sem balanço", () => {
  const poses = run("idle", 10, 0, true);
  assert.ok(poses.every((p) => p.face.eyeBlink_L === 0 && p.breath === 0 && p.orbit === 0));
});
test("tela pequena enquadra o rosto; grande, os aros", () => {
  assert.ok(framing(120, 120).h < framing(800, 600).h);
  assert.ok(framing(390, 780).h >= 12.6 / 0.5);
});
