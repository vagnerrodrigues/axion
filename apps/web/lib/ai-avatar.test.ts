import assert from "node:assert/strict";
import { test } from "node:test";
import { EYES, frameFor, IMAGE, MOUTH } from "./ai-avatar/framing.ts";

test("o rosto inteiro aparece em qualquer proporção e tamanho", () => {
  for (const [w, h] of [[1920, 1080], [1280, 720], [390, 760], [420, 420], [1000, 300], [64, 64], [140, 200]] as const) {
    const f = frameFor(w, h);
    assert.ok(Math.abs(f.w / f.h - w / h) < 1e-9, `proporção em ${w}×${h}`);
    // testa (y=182), queixo (y=636) e têmporas (x=653 a 1075)
    for (const [x, y] of [[653, 182], [1075, 636], [EYES[0].x, EYES[0].y], [MOUTH.x, MOUTH.y]] as const) {
      assert.ok(Math.abs(x - f.cx) <= f.w / 2 && Math.abs(y - f.cy) <= f.h / 2, `(${x}, ${y}) cortado em ${w}×${h}`);
    }
  }
});

test("num contêiner 16:9 aparece a imagem de referência inteira", () => {
  const f = frameFor(IMAGE.w, IMAGE.h);
  assert.deepEqual([f.cx, f.cy, f.h], [IMAGE.w / 2, IMAGE.h / 2, IMAGE.h]);
});
