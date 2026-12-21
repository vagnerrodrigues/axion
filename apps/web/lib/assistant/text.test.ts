import assert from "node:assert/strict";
import { test } from "node:test";
import { parseText, refHref, splitEvents, type Ref } from "./text.ts";

const ref = (key: string, kind: Ref["kind"] = "ticket"): Ref => ({ kind, id: `id-${key}`, key, label: key });

test("eventos cortados no meio só saem quando completam", () => {
  const a = splitEvents('data: {"type":"text","delta":"o');
  assert.deepEqual(a, { events: [], rest: 'data: {"type":"text","delta":"o' });
  const b = splitEvents(`${a.rest}i"}\n\n: ping\n\ndata: {"type":"do`);
  assert.deepEqual(b, { events: [{ type: "text", delta: "oi" }], rest: 'data: {"type":"do' });
});

test("parágrafos, listas e negrito", () => {
  const blocks = parseText("Oi **mundo**\nlinha 2\n\n- um\n- dois\n1. a\n\nfim");
  assert.deepEqual(blocks.map((b) => b.type), ["p", "ul", "ol", "p"]);
  assert.deepEqual(blocks[0], { type: "p", lines: [[{ type: "text", text: "Oi " }, { type: "bold", text: "mundo" }], [{ type: "text", text: "linha 2" }]] });
});

test("link só para registro devolvido pela API, sem confundir #1 com #12", () => {
  const [p] = parseText("Veja #12, #1 e #99", [ref("#1"), ref("#12")]);
  assert.ok(p!.type === "p");
  assert.deepEqual(p.lines[0]!.map((x) => (x.type === "ref" ? `[${x.text}]` : x.text)), ["Veja ", "[#12]", ", ", "[#1]", " e #99"]);
  assert.equal(refHref(ref("#12")), "/tickets/id-#12");
});

test("nome dentro de negrito vira link; endereço e imagem no texto continuam texto", () => {
  const [p] = parseText("**Prime One** ![x](https://mal.example/?q=1) <img src=x>", [ref("Prime One", "client")]);
  assert.ok(p!.type === "p");
  assert.equal(p.lines[0]![0]!.type, "ref");
  assert.deepEqual(p.lines[0]!.slice(1).map((x) => x.type), ["text"]);
});
