import assert from "node:assert/strict";
import { test } from "node:test";
import { pastedFiles } from "./paste.ts";

const clip = (files: File[], text: Record<string, string> = {}) =>
  ({ files: files as unknown as FileList, getData: (t: string) => text[t] ?? "" });
const png = () => new File(["x"], "image.png", { type: "image/png" });
const now = new Date(2026, 11, 24, 9, 5, 7);

test("print colado vira arquivo com a hora no nome", () => {
  const [f] = pastedFiles(clip([png()]), now);
  assert.equal(f!.name, "image-20261224-090507.png");
  assert.equal(f!.type, "image/png");
});
test("imagem copiada de uma página (html sem texto) também vai como arquivo", () => {
  assert.equal(pastedFiles(clip([png()], { "text/html": "<img>" }), now).length, 1);
});
test("células do Excel colam como texto, não como imagem", () => {
  assert.deepEqual(pastedFiles(clip([png()], { "text/html": "<table>", "text/plain": "A\tB" }), now), []);
});
test("arquivo copiado do Finder traz o nome como texto e continua arquivo, com o nome dele", () => {
  assert.equal(pastedFiles(clip([new File(["x"], "nota.pdf")], { "text/plain": "nota.pdf" }), now)[0]!.name, "nota.pdf");
});
test("só texto não tem arquivo", () => assert.deepEqual(pastedFiles(clip([], { "text/plain": "oi" }), now), []));
