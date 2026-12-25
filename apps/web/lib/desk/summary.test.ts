import assert from "node:assert/strict";
import { test } from "node:test";
import { countMessages, countReopenings, deadline, handlers } from "./summary.ts";

const ev = (from: string, to: string) => ({ id: "1", action: "ticket.updated", actorType: "user", actorName: null, createdAt: "", metadata: { changes: { status: { from, to } } } });

test("reabertura conta só a volta de um status encerrado", () => {
  assert.equal(countReopenings([ev("open", "resolved"), ev("resolved", "open"), ev("resolved", "closed"), ev("closed", "open")]), 2);
});

test("mensagens separadas em equipe, cliente e notas", () => {
  assert.deepEqual(countMessages([
    { visibility: "public", authorType: "user" }, { visibility: "public", authorType: "contact" }, { visibility: "internal", authorType: "user" },
  ]), { notes: 1, client: 1, team: 1 });
});

test("tempo por responsável ignora o que passou encerrado", () => {
  const span = (status: "open" | "closed", assigneeName: string | null, minutes: number) => ({ status, assigneeName, minutes, businessMinutes: minutes / 2, enteredAt: "", leftAt: null, teamName: null });
  assert.deepEqual(handlers([span("open", null, 10), span("open", "Ana", 60), span("closed", "Ana", 999)], false), [{ name: "Ana", minutes: 60 }, { name: null, minutes: 10 }]);
  assert.equal(handlers([span("open", "Ana", 60)], true)[0]!.minutes, 30);
});

test("situação do prazo", () => {
  const due = "2026-01-10T12:00:00Z", now = Date.parse("2026-01-10T13:00:00Z");
  assert.equal(deadline(null, null, false, now), "none");
  assert.equal(deadline(due, "2026-01-10T11:00:00Z", false, now), "onTime");
  assert.equal(deadline(due, null, false, now), "late");
  assert.equal(deadline(due, null, false, Date.parse("2026-01-10T11:00:00Z")), "pending");
});
