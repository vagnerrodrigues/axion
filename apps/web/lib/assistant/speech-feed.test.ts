import assert from "node:assert/strict";
import { test } from "node:test";
import { ready, shortStart } from "./speech-feed.ts";

test("entrega só frases completas, sem repetir", () => {
  const a = ready("Há 3 chamados. O primeiro", 0);
  assert.equal(a.piece, "Há 3 chamados.");
  const b = ready("Há 3 chamados. O primeiro é o 3.5 da lista:\n1. Imp", a.next);
  assert.equal(b.piece, " O primeiro é o 3.5 da lista:\n");
  assert.equal(ready("Há 3 chamados. O primeiro é o 3.5 da lista:\n1. Imp", b.next).piece, "");
  assert.equal(ready("<think>pensando. ", 0).piece, "");
});

test("começa a falar na primeira vírgula, sem esperar a frase", () => {
  const text = "Claro, Vagner, vou olhar os chamados em aberto, um por um, e ja";
  assert.equal(ready(text, 0).piece, "");
  assert.equal(ready(text, 0, true).piece, "Claro, Vagner, vou olhar os chamados em aberto,");
  assert.equal(ready("Ok, ", 0, true).piece, "");
  const long = "Encontrei doze chamados em aberto nesta manhã, sendo três deles com o prazo estourado e dois sem responsável definido.";
  assert.deepEqual(shortStart([long]), ["Encontrei doze chamados em aberto nesta manhã,", "sendo três deles com o prazo estourado e dois sem responsável definido."]);
  assert.deepEqual(shortStart(["Frase curta, ok."]), ["Frase curta, ok."]);
});
