import assert from "node:assert/strict";
import { test } from "node:test";
import { EYES, frameFor, IMAGE, MOUTH } from "./ai-avatar/framing.ts";

test("o rosto inteiro aparece em qualquer proporção e tamanho", () => {
  for (const [w, h] of [[1920, 1080], [1050, 810], [390, 370], [360, 144], [420, 420], [1000, 300], [64, 64], [140, 200]] as const) {
    const f = frameFor(w, h);
    assert.ok(Math.abs(f.w / f.h - w / h) < 1e-9, `proporção em ${w}×${h}`);
    // testa (y=300), queixo (y=755) e têmporas (x=710 a 1120)
    for (const [x, y] of [[710, 300], [1120, 755], [EYES[0].x, EYES[0].y], [MOUTH.x, MOUTH.y]] as const) {
      assert.ok(Math.abs(x - f.cx) <= f.w / 2 && Math.abs(y - f.cy) <= f.h / 2, `(${x}, ${y}) cortado em ${w}×${h}`);
    }
  }
});

test("num contêiner alto aparece o busto inteiro", () => {
  const f = frameFor(IMAGE.w, IMAGE.h);
  assert.deepEqual([f.cx, f.cy, f.h], [IMAGE.w / 2, IMAGE.h / 2, IMAGE.h]);
});
