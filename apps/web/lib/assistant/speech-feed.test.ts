import assert from "node:assert/strict";
import { test } from "node:test";
import { ready } from "./speech-feed.ts";

test("entrega só frases completas, sem repetir", () => {
  const a = ready("Há 3 chamados. O primeiro", 0);
  assert.equal(a.piece, "Há 3 chamados.");
  const b = ready("Há 3 chamados. O primeiro é o 3.5 da lista:\n1. Imp", a.next);
  assert.equal(b.piece, " O primeiro é o 3.5 da lista:\n");
  assert.equal(ready("Há 3 chamados. O primeiro é o 3.5 da lista:\n1. Imp", b.next).piece, "");
  assert.equal(ready("<think>pensando. ", 0).piece, "");
});
