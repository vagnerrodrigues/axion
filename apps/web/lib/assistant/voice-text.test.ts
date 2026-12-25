import assert from "node:assert/strict";
import { test } from "node:test";
import { isEcho, isNoise, pickVoice, sentences, speakable } from "./voice-text.ts";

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
test("prepara siglas, valores e datas e divide em frases", () => {
  assert.deepEqual(sentences("O SLA do SAP B1 vence 25/12 às 14h30. A NF-e nº 10 é de R$ 1.250,50"), [
    "O esse ele á do sap bê um vence 25 de dezembro às 14 horas e 30.",
    "A nota fiscal eletrônica número 10 é de 1.250 reais e 50 centavos.",
  ]);
  assert.deepEqual(sentences("Um.\nDois\nTrês? Quatro."), ["Um.", "Dois. Três? Quatro."]);
  assert.deepEqual(sentences("Due 25/12, SLA ok.", "en"), ["Due 25/12, SLA ok."]);
});
