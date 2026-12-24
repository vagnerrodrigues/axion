import assert from "node:assert/strict";
import { test } from "node:test";
import * as flow from "@axion/flow";
import * as ed from "./flow-editor.ts";

test("listas do editor são as mesmas que o motor aceita", () => {
  assert.deepEqual([...ed.TRIGGERS], Object.keys(flow.TRIGGERS));
  assert.deepEqual([...ed.ACTIONS].sort(), Object.keys(flow.ACTIONS).sort());
  assert.deepEqual([...ed.RECIPIENTS], [...flow.RECIPIENTS]);
  assert.deepEqual([...ed.TASK_ROLES], [...flow.TASK_ROLES]);
  assert.deepEqual([...ed.EVENTS], [...flow.MESSAGES]);
  assert.equal(new Set(ed.PALETTE.flatMap((g) => g.items)).size, ed.ITEM_KEYS.length);
});

test("condição: vai e volta, e o motor avalia igual", () => {
  const src = '${steps.Wait.timedOut == true && ticket.status != "closed"}';
  const c = ed.parseCondition(src)!;
  assert.deepEqual(c, { join: "&&", clauses: [{ path: "steps.Wait.timedOut", op: "==", value: true }, { path: "ticket.status", op: "!=", value: "closed" }] });
  assert.equal(ed.formatCondition(c), src);
  assert.equal(flow.evaluate(ed.formatCondition(c)!, { steps: { Wait: { timedOut: true } }, ticket: { status: "open" } }), true);
  assert.deepEqual(ed.parseCondition('ticket.subject == "a && b"')!.clauses, [{ path: "ticket.subject", op: "==", value: "a && b" }]);
  assert.equal(ed.parseCondition("a == true && b == true || c == true"), null);
  assert.equal(ed.parseCondition("ticket.number > 3"), null);
  assert.deepEqual(ed.parseCondition("event.body.level == 5")!.clauses, [{ path: "event.body.level", op: "==", value: 5 }]);
  assert.deepEqual(["5", "05", "true", "alta", "-1.5"].map(ed.typedValue), [5, "05", true, "alta", -1.5]);
  assert.equal(flow.evaluate(ed.formatCondition({ join: "&&", clauses: [{ path: "event.body.level", op: "==", value: ed.typedValue("5") }] })!, { event: { body: { level: 5 } } }), true);
  assert.equal(ed.formatCondition({ join: "&&", clauses: [] }), undefined);
});

test("todo modelo pronto abre nos campos simples de condição", () => {
  for (const t of flow.listTemplates("pt-BR")) for (const f of Object.values(flow.parseBpmn(t.xml).flows)) if (f.condition) assert.ok(ed.parseCondition(f.condition), `${t.key}: ${f.condition}`);
});

test("duração em número e unidade, aceita pelo motor", () => {
  assert.deepEqual(ed.fromIso("PT15M"), { n: 15, unit: "M" });
  assert.deepEqual(ed.fromIso("PT1H30M"), { n: 90, unit: "M" });
  assert.deepEqual(ed.fromIso("PT24H"), { n: 24, unit: "H" });
  assert.deepEqual(ed.fromIso("P1W"), { n: 7, unit: "D" });
  assert.equal(ed.fromIso("PT0S"), null);
  assert.equal(ed.fromIso("amanhã"), null);
  assert.equal(flow.parseDuration(ed.toIso(3, "D")), 3 * 86_400_000);
});

test("configuração vazia some e chave de opção é única", () => {
  assert.deepEqual(ed.clean({ a: "", b: [], c: { d: null }, e: false, f: 0 }), { e: false, f: 0 });
  assert.deepEqual(ed.readConfig("[1]"), {});
  assert.equal(ed.outcomeKey("Solução confere!", []), "solucao_confere");
  assert.equal(ed.outcomeKey("Sim", ["sim"]), "sim_2");
  assert.equal(ed.outcomeKey("123", []), "opcao");
  assert.ok(flow.taskSchema.safeParse({ assignee: "manager", outcomes: [{ key: ed.outcomeKey("¿Aprobar?", []), label: "¿Aprobar?" }] }).success);
});
