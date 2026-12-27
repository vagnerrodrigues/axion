import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { AVATAR_THEMES, resolveAvatar } from "./themes.ts";

test("a escolha da pessoa vence a da organização; valor desconhecido é ignorado", () => {
  assert.equal(resolveAvatar(null, null), "livia");
  assert.equal(resolveAvatar("humanoid", "globe"), "livia");
  assert.equal(resolveAvatar(null, "aurora"), "aurora");
  assert.equal(resolveAvatar("globe", "aurora"), "globe");
  assert.equal(resolveAvatar("apagado", "pulse"), "pulse");
});
test("a API aceita exatamente os temas que a tela desenha, e todos têm nome nos três idiomas", () => {
  const api = readFileSync(new URL("../../../api/src/common/avatar-themes.ts", import.meta.url), "utf8");
  assert.deepEqual([...api.match(/\[(.*)\]/)![1]!.matchAll(/"([a-z-]+)"/g)].map((m) => m[1]), [...AVATAR_THEMES]);
  for (const locale of ["pt-BR", "en", "es"]) {
    const t = JSON.parse(readFileSync(new URL(`../../messages/${locale}.json`, import.meta.url), "utf8")).avatarThemes;
    for (const theme of AVATAR_THEMES) assert.ok(t.names[theme] && t.hints[theme], `${locale}: ${theme}`);
  }
});
