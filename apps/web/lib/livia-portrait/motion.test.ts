import assert from "node:assert/strict";
import { test } from "node:test";
import { animator, framing, IMAGE, mouthShape, type Pose } from "./motion.ts";

test("o rosto fica no centro e o logotipo acima dos controles em telas de mesa", () => {
  for (const [w, h] of [[1460, 1080], [1170, 730], [900, 700]] as const) {
    const f = framing(w, h, 150);
    assert.ok(Math.abs(f.x + IMAGE.faceX * f.scale - w / 2) < 0.01);
    assert.ok(f.y + 800 * f.scale <= h - 150 + 1, `${w}x${h}: logotipo coberto`);
    assert.ok(f.y >= 0);
  }
});

test("sem áudio a boca fica fechada; com áudio abre conforme o som", () => {
  assert.equal(mouthShape(0, "A").open, 0);
  assert.equal(mouthShape(0.8, "MBP").open, 0);
  assert.ok(mouthShape(0.8, "A").open > mouthShape(0.8, "I").open);
  assert.ok(mouthShape(0.5, null).open > 0);
});

// sorteio repetível
const seeded = (seed = 11) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
type State = "idle" | "listening" | "processing" | "speaking";
const run = (state: State, seconds = 90, still = false) => {
  const step = animator(seeded());
  return Array.from({ length: seconds * 60 }, () => ({ ...step(1 / 60, { state, level: 0.7, viseme: "A", still }) }));
};
const peak = (list: Pose[], key: keyof Pose) => Math.max(...list.map((p) => Math.abs(p[key])));

test("a cabeça se move em três eixos, dentro do alcance e sem solavanco", () => {
  for (const state of ["idle", "listening", "processing", "speaking"] as const) {
    const poses = run(state);
    for (const key of ["yaw", "pitch", "roll"] as const) {
      // abaixo de 0,3 (uns 3°) ninguém percebe na tela
      assert.ok(peak(poses, key) > 0.3 && peak(poses, key) < 1.15, `${state} ${key}: ${peak(poses, key)}`);
      assert.ok(poses.every((p, i) => i === 0 || Math.abs(p[key] - poses[i - 1]![key]) < 0.1), `${state} ${key} saltou`);
    }
    assert.ok(poses.some((p) => Math.abs(p.yaw) < 0.12 && Math.abs(p.roll) < 0.12), "volta ao centro");
  }
});

test("as piscadas têm intervalos variados", () => {
  const starts = run("idle").flatMap((p, i, all) => (p.blink > 0 && !all[i - 1]?.blink ? [i / 60] : []));
  const gaps = starts.slice(1).map((t, i) => t - starts[i]!);
  assert.ok(gaps.length > 12);
  assert.ok(new Set(gaps.map((g) => g.toFixed(1))).size > gaps.length / 2);
});

test("fala só no estado de fala; com movimento reduzido só a boca se mexe", () => {
  assert.equal(peak(run("idle"), "open"), 0);
  assert.ok(peak(run("speaking"), "open") > 10);
  const still = run("speaking", 30, true);
  assert.ok(peak(still, "open") > 10);
  for (const key of ["yaw", "pitch", "roll", "blink", "gazeX", "breath", "lean", "sway"] as const) assert.equal(peak(still, key), 0, key);
});
