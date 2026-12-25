import assert from "node:assert/strict";
import { test } from "node:test";
import { flatOptions, highlight, inUse, linesOf, searchTree, pathName, pathTo } from "./classification.ts";

const n = (id: string, parentId: string | null, name: string, active = true) => ({ id, parentId, name, active });
const rows = [n("s", null, "SAP"), n("c", "s", "Compras"), n("p", "c", "Pedido"), n("x", null, "Portal", false), n("a", "x", "Acesso")];

test("monta o caminho da raiz ao item", () => {
  assert.equal(pathName(rows, "p"), "SAP › Compras › Pedido");
  assert.deepEqual(pathTo(rows, "nada"), []);
  assert.deepEqual(flatOptions(rows).map((o) => o.name), ["Portal", "Portal › Acesso", "SAP", "SAP › Compras", "SAP › Compras › Pedido"]);
});
test("categoria desativada leva junto o que está abaixo", () => assert.deepEqual(inUse(rows).map((r) => r.id), ["s", "c", "p"]));
test("não trava num ciclo", () => assert.equal(pathTo([n("a", "b", "A"), n("b", "a", "B")], "a").length, 2));
test("lê um nome por linha, sem vazios nem repetidos", () => assert.deepEqual(linesOf(" Compras \n\nVendas\ncompras"), ["Compras", "Vendas"]));
test("busca em todos os níveis, sem acento nem hífen", () => {
  const deep = [n("s", null, "SAP"), n("a", "s", "Addons"), n("i", "a", "Invent"), n("t", "i", "TaxPlus"), n("f", "t", "NF-e"), n("c", "s", "Conciliação")];
  const found = (q: string) => searchTree(deep, q).map((p) => p.at(-1)!.id);
  assert.deepEqual(found("invent"), ["i"]);
  assert.deepEqual(found("invent nfe"), ["f"]);
  assert.deepEqual(found("conciliacao"), ["c"]);
  assert.deepEqual(found("  "), []);
  assert.deepEqual(highlight("NF-e", ["nfe"]).filter((x) => x.hit).map((x) => x.text), ["NF", "e"]);
});
