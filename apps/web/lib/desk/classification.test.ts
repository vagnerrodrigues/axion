import assert from "node:assert/strict";
import { test } from "node:test";
import { flatOptions, inUse, linesOf, pathName, pathTo } from "./classification.ts";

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
