import assert from "node:assert/strict";
import { test } from "node:test";
import { fold, highlight, matchesAll } from "./search.ts";

test("ignora acento e maiúscula sem mudar o tamanho do texto", () => {
  assert.equal(fold("Solicitação NÃO"), "solicitacao nao");
  assert.equal(fold("👍 Ação").length, "👍 Ação".length);
});
test("todas as palavras precisam aparecer, em qualquer campo", () => {
  assert.ok(matchesAll("#5 onboard", "5", "Onboarding"));
  assert.ok(!matchesAll("onboard sap", "Onboarding", null));
});
test("marca o pedaço que casou, com o texto original", () => {
  assert.deepEqual(highlight("Emissão de nota", "emissao"), [{ text: "Emissão", hit: true }, { text: " de nota", hit: false }]);
  assert.deepEqual(highlight("nada", "#"), [{ text: "nada", hit: false }]);
});
