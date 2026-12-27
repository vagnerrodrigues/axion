import assert from "node:assert/strict";
import { test } from "node:test";
import { animator, framing, IMAGE, mouthShape } from "./motion.ts";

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

test("a pose pisca, fala só no estado de fala e fica parada com movimento reduzido", () => {
  const run = (state: "idle" | "speaking", still: boolean) => {
    const step = animator(() => 0.5);
    let blink = 0, open = 0, head = 0;
    for (let i = 0; i < 600; i++) {
      const p = step(1 / 60, { state, level: 0.7, viseme: "A", still });
      blink = Math.max(blink, p.blink); open = Math.max(open, p.open); head = Math.max(head, Math.abs(p.headX));
    }
    return { blink, open, head };
  };
  assert.ok(run("idle", false).blink > 0.9);
  assert.equal(run("idle", false).open, 0);
  assert.ok(run("speaking", false).open > 10);
  assert.deepEqual([run("idle", true).blink, run("idle", true).head], [0, 0]);
});
