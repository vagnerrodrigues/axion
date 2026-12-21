import assert from "node:assert/strict";
import { test } from "node:test";
import { parseIntake } from "./intake.ts";

test("lê problema, perguntas e 'já tentado'", () => {
  const r = parseIntake("nao consigo acessar o sap\n\nAparece alguma mensagem de erro? Se sim, escreva aqui.\nerro na senha\n\nDesde quando isso acontece?\nhoje\n\nJá tentado sem sucesso: reiniciar");
  assert.equal(r?.problem, "nao consigo acessar o sap");
  assert.deepEqual(r?.answers.map((a) => a.answer), ["erro na senha", "hoje", "reiniciar"]);
  assert.equal(r?.answers[2]!.question, "Já tentado sem sucesso");
});

test("texto livre não vira resumo", () => {
  assert.equal(parseIntake("O usuário não acessa o SAP desde hoje. Erro de senha."), null);
  assert.equal(parseIntake("Primeiro parágrafo.\n\nSegundo parágrafo sem pergunta."), null);
  assert.equal(parseIntake(null), null);
});
