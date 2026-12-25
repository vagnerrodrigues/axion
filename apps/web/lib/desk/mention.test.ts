import assert from "node:assert/strict";
import { test } from "node:test";
import { mentionedNames, mentionQuery, suggest } from "./mention.ts";

const people = ["Maria", "Maria Paula", "João Souza"].map((name, i) => ({ identityId: String(i), name }));

test("abre o menu no @ digitado, não dentro de e-mail nem depois de quebrar a linha", () => {
  assert.deepEqual(mentionQuery("oi @jo", 6), { start: 3, query: "jo" });
  assert.equal(mentionQuery("fulano@empresa", 14), null);
  assert.equal(mentionQuery("@ana\nx", 6), null);
});
test("sugere por qualquer palavra, sem acento; nome completo fecha", () => {
  assert.deepEqual(suggest(people, "joao").map((p) => p.name), ["João Souza"]);
  assert.deepEqual(suggest(people, "sou").map((p) => p.name), ["João Souza"]);
  assert.deepEqual(suggest(people, "Maria "), []);
});
test("o nome mais longo vence", () => {
  assert.deepEqual(mentionedNames("@maria paula e x@maria", people), ["Maria Paula"]);
  assert.deepEqual(mentionedNames("@Maria, veja", people), ["Maria"]);
});
