import assert from "node:assert/strict";
import { test } from "node:test";
import { createBehavior, framing, type CharacterState, type Input, type Pose } from "./behavior.ts";
import { spoken, timeline } from "./visemes.ts";

function character() {
  let seed = 7, time = 0;
  const step = createBehavior(() => (seed = (seed * 48271) % 2147483647) / 2147483647);
  return (state: CharacterState, seconds: number, extra: Partial<Input> = {}) => {
    const poses: Pose[] = [];
    for (let i = 0; i < seconds * 30; i++, time += 1 / 30) poses.push(step({ state, time, dt: 1 / 30, level: 0, pointer: null, ...extra }));
    return poses;
  };
}
const run = (state: CharacterState, seconds: number, extra: Partial<Input> = {}) => character()(state, seconds, extra);
const last = (p: Pose[]) => p.at(-1)!;
const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;

test("pisca em intervalos irregulares e fica de olhos abertos", () => {
  const poses = run("idle", 60);
  const shut = poses.map((p) => p.face.eyeBlink_L! > 0.6);
  const starts = shut.flatMap((s, i) => (s && !shut[i - 1] ? [i] : []));
  assert.ok(starts.length >= 8);
  assert.ok(new Set(starts.slice(1).map((v, i) => v - starts[i]!)).size > 5);
  assert.ok(shut.filter(Boolean).length / shut.length < 0.1);
  assert.ok(poses.some((p) => Math.abs(p.face.eyeBlink_L! - p.face.eyeBlink_R!) > 0.15), "os olhos não piscam em bloco");
});
test("os olhos têm micro movimentos, próprios de cada um, sem vagar", () => {
  const poses = run("listening", 20);
  const xs = poses.map((p) => p.gazeL[0]);
  assert.ok(Math.max(...xs) - Math.min(...xs) > 0.03);
  assert.ok(xs.every((x) => Math.abs(x) < 0.15), "escutando, olha para a câmera");
  assert.ok(poses.some((p) => Math.abs(p.gazeL[0] - p.gazeR[0]) > 0.008));
});
test("a cabeça alterna movimento e estabilidade, sem saltos", () => {
  const poses = run("idle", 60);
  const speed = poses.slice(1).map((p, i) => Math.abs(p.head[1] - poses[i]!.head[1]));
  assert.ok(Math.max(...speed) < 0.006);
  assert.ok(speed.filter((v) => v < 0.0005).length > speed.length * 0.25);
  assert.ok(speed.some((v) => v > 0.001));
});
test("a boca segue o volume e o formato, e fecha quando a fala termina", () => {
  const who = character();
  assert.ok(last(who("speaking", 1, { level: 0.35, viseme: "A" })).face.jawOpen! > 0.3);
  const round = last(who("speaking", 0.5, { level: 0.35, viseme: "U" }));
  assert.ok(round.face.mouthPucker! > 0.4);
  const closed = last(who("speaking", 0.4, { level: 0.35, viseme: "MBP" }));
  assert.ok(closed.face.jawOpen! < 0.02 && closed.face.mouthPress_L! > 0.3);
  assert.ok(last(who("speaking", 0.5, { level: 0.35 })).face.jawOpen! > 0.15, "sem texto, só o volume");
  const after = last(who("idle", 0.6, { level: 0.35, viseme: "A" }));
  for (const [name, v] of Object.entries(after.face)) if (/^(jaw|mouth)(?!Smile|Press)/.test(name)) assert.equal(v, 0, name);
  assert.equal(last(run("speaking", 1, { viseme: "A" })).face.jawOpen, 0);
  assert.equal(last(run("listening", 1, { level: 0.35, viseme: "A" })).face.jawOpen, 0);
});
test("cada estado muda olhar, expressão, cabeça e aros", () => {
  const idle = run("idle", 6), listening = run("listening", 6), thinking = run("thinking", 6), alert = run("alert", 6);
  assert.ok(mean(thinking.slice(30).map((p) => Math.abs(p.gazeL[1]))) > 0.2);
  assert.ok(last(thinking).face.eyeSquint_L! > 0.15 && last(thinking).pulse > 0.9);
  assert.ok(last(listening).face.browInnerUp_L! > 0.2);
  assert.ok(mean(listening.map((p) => p.head[2])) > mean(idle.map((p) => p.head[2])) + 0.02);
  assert.ok(last(alert).face.eyeWide_L! > last(listening).face.eyeWide_L!);
  assert.ok(last(listening).rings > last(idle).rings);
  const executing = last(run("executing", 6));
  assert.ok(executing.orbit > last(thinking).orbit && executing.rings > last(listening).rings, "executando tem sinal próprio");
  assert.ok(mean(idle.map((p) => p.face.mouthSmile_L!)) < 0.01, "sem sorriso permanente");
});
test("movimento reduzido: sem piscada, sem balanço", () => {
  const poses = run("idle", 10, { still: true });
  assert.ok(poses.every((p) => p.face.eyeBlink_L === 0 && p.breath === 0 && p.orbit === 0 && p.head.every((v) => v === 0) && p.gazeL[0] === 0));
});
test("visemas saem do texto e o silêncio das pontas fica de fora", () => {
  const tl = timeline("Mapa, vovô.");
  assert.equal(tl.at(0), "MBP");
  const seen = new Set(Array.from({ length: 200 }, (_, i) => tl.at(i / 200)));
  for (const v of ["A", "FV", "O", "sil", "MBP"] as const) assert.ok(seen.has(v), v);
  assert.equal(tl.at(1), "sil");
  assert.equal(timeline("").at(0.5), "sil");
  assert.deepEqual(spoken(new Float32Array([0, 0, 0.5, -0.5, 0, 0]), 2), [1, 2]);
});
test("tela pequena enquadra o rosto; grande, os aros", () => {
  assert.ok(framing(120, 120).h < framing(800, 600).h);
  assert.ok(framing(390, 780).h >= 12.6 / 0.5);
});
