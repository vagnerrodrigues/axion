import assert from "node:assert/strict";
import { test } from "node:test";
import { isEcho, isNoise, pickVoice, speakable } from "./voice-text.ts";

test("fala o texto sem marcação nem links", () => {
  assert.equal(speakable("**Há 2 chamados.**\n- #10 parado\n- veja [o painel](https://x.y/z)\n[[ticket:1]]"), "Há 2 chamados.\nnúmero 10 parado\nveja o painel");
});
test("corta resposta longa no fim de uma frase", () => {
  assert.equal(speakable("Primeira frase. Segunda frase bem comprida.", 22), "Primeira frase.");
});
test("só usa voz feminina e local do aparelho", () => {
  const v = (name: string, lang: string, localService = true) => ({ name, lang, localService });
  assert.equal(pickVoice([v("Daniel", "pt-BR"), v("Google português do Brasil", "pt-BR", false), v("Microsoft Maria", "pt-BR")], "pt-BR")?.name, "Microsoft Maria");
  assert.equal(pickVoice([v("Daniel", "pt-BR"), v("Microsoft Francisca Online", "pt-BR", false)], "pt-BR"), null);
});
test("não lê emojis, carinhas, raciocínio nem símbolos", () => {
  assert.equal(speakable("<think>vou sorrir</think>Claro! 😊👍🏽 Já vi :) Menu → Chamados 🇧🇷 ✅."), "Claro! Já vi Menu, Chamados.");
});
test("microfone aberto ignora ruído e a própria voz dela", () => {
  assert.ok(isNoise(" . ") && isNoise("Legendas pela comunidade Amara.org"));
  assert.ok(!isNoise("sim"));
  const said = "Há três chamados abertos e um deles está parado. Quer que eu abra o mais crítico?";
  assert.ok(isEcho("um deles está parado quer que eu abra", said));
  assert.ok(!isEcho("sim, abra o mais urgente para mim agora", said));
  assert.ok(!isEcho("o mais crítico", said));
});
