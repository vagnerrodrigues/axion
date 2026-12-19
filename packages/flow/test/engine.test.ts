import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BpmnValidationError, completeToken, deliverMessage, evaluate, parseBpmn, parseDuration, startInstance } from "../src/index.js";

const load = (name: string) => parseBpmn(readFileSync(new URL(`../processes/${name}.bpmn`, import.meta.url), "utf8"));
const t0 = new Date("2026-12-19T12:00:00Z");

describe("expressões", () => {
  it("compara, combina e lê caminhos", () => {
    const v = { ticket: { status: "open", priority: 2 }, ok: true };
    expect(evaluate('${ticket.status == "open" && ticket.priority >= 2}', v)).toBe(true);
    expect(evaluate("${!ok || ticket.priority < 1}", v)).toBe(false);
    expect(evaluate("${(ticket.priority > 5) || ok}", v)).toBe(true);
    expect(evaluate("${missing.path == null}", v)).toBe(false); // undefined !== null
  });
  it("recusa código e caminhos perigosos", () => {
    expect(() => evaluate("${constructor.constructor}", {})).toThrow();
    expect(() => evaluate("${a; process.exit()}", {})).toThrow();
    expect(() => evaluate("${__proto__.x == 1}", {})).toThrow();
  });
});

describe("durações", () => {
  it("converte ISO 8601", () => {
    expect(parseDuration("PT4H")).toBe(4 * 3_600_000);
    expect(parseDuration("P1DT30M")).toBe(86_400_000 + 1_800_000);
    expect(() => parseDuration("P1M")).toThrow(); // mês não é suportado
  });
});

describe("validação do BPMN", () => {
  it("rejeita elementos fora do subconjunto e nós soltos", () => {
    const xml = `<definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL"><process id="p">
      <startEvent id="s"/><scriptTask id="x"/><task id="orphan"/><endEvent id="e"/>
      <sequenceFlow id="f" sourceRef="s" targetRef="e"/></process></definitions>`;
    try { parseBpmn(xml); expect.unreachable(); } catch (e) {
      expect(e).toBeInstanceOf(BpmnValidationError);
      const p = (e as BpmnValidationError).problems.join("\n");
      expect(p).toMatch(/scriptTask/);
      expect(p).toMatch(/<task>/);
    }
  });
});

describe("escalonamento de SLA", () => {
  const model = load("sla-escalation");

  it("agenda o timer de 80% e, sem resolução, escala e pede contato com o cliente", () => {
    let r = startInstance(model, { ticket: { id: "T-1", status: "open" } }, t0);
    expect(r.effects).toEqual([{ kind: "timer", tokenId: "t1", nodeId: "wait80", dueAt: "2026-12-19T15:12:00.000Z" }]);
    r = completeToken(model, r.state, "t1", {}, new Date("2026-12-19T15:12:00Z"));
    expect(r.effects[0]).toMatchObject({ kind: "serviceTask", nodeId: "warn", taskType: "notify" });
    r = completeToken(model, r.state, r.effects[0]!.kind === "serviceTask" ? r.effects[0]!.tokenId : "");
    expect(r.effects[0]).toMatchObject({ kind: "timer", nodeId: "wait100" });
    r = completeToken(model, r.state, (r.effects[0] as { tokenId: string }).tokenId);
    expect(r.effects[0]).toMatchObject({ kind: "serviceTask", nodeId: "escalate" });
    r = completeToken(model, r.state, (r.effects[0] as { tokenId: string }).tokenId);
    expect(r.effects[0]).toMatchObject({ kind: "userTask", nodeId: "contact", assignee: "coordinator" });
    r = completeToken(model, r.state, (r.effects[0] as { tokenId: string }).tokenId);
    expect(r.effects).toEqual([{ kind: "completed" }]);
    expect(r.state.status).toBe("completed");
  });

  it("encerra sem escalar quando o chamado já foi resolvido", () => {
    let r = startInstance(model, { ticket: { status: "open" } }, t0);
    r = completeToken(model, r.state, "t1");
    r = completeToken(model, r.state, (r.effects[0] as { tokenId: string }).tokenId);
    r = completeToken(model, r.state, (r.effects[0] as { tokenId: string }).tokenId, { ticket: { status: "resolved" } });
    expect(r.effects).toEqual([{ kind: "completed" }]);
    expect(r.state.history.map((h) => h.nodeId)).not.toContain("escalate");
  });

  it("não altera o estado recebido (funções puras)", () => {
    const r = startInstance(model, { ticket: { status: "open" } }, t0);
    const before = JSON.stringify(r.state);
    completeToken(model, r.state, "t1");
    expect(JSON.stringify(r.state)).toBe(before);
  });
});

describe("aprovação de ação de IA", () => {
  const model = load("ai-action-approval");
  const tok = (r: { effects: unknown[] }, i = 0) => (r.effects[i] as { tokenId: string }).tokenId;

  it("aprovada: executa e audita em paralelo e só conclui quando os dois terminam", () => {
    let r = startInstance(model, {}, t0);
    expect(r.effects[0]).toMatchObject({ kind: "serviceTask", taskType: "ai-agent" });
    r = completeToken(model, r.state, tok(r), { proposal: { action: "reply" } });
    expect(r.effects[0]).toMatchObject({ kind: "userTask", nodeId: "review" });
    r = completeToken(model, r.state, tok(r), { approval: { decision: "approved", by: "u1" } });
    expect(r.effects.map((e) => (e as { nodeId?: string }).nodeId).sort()).toEqual(["audit", "execute"]);
    const [a, b] = [tok(r, 0), tok(r, 1)];
    const half = completeToken(model, r.state, a);
    expect(half.state.status).toBe("running");
    expect(half.effects).toEqual([]);
    const done = completeToken(model, half.state, b);
    expect(done.effects).toEqual([{ kind: "completed" }]);
  });

  it("rejeitada: não executa a ação", () => {
    let r = startInstance(model, {}, t0);
    r = completeToken(model, r.state, tok(r));
    r = completeToken(model, r.state, tok(r), { approval: { decision: "rejected" } });
    expect(r.effects[0]).toMatchObject({ nodeId: "discard" });
    r = completeToken(model, r.state, tok(r));
    expect(r.state.status).toBe("completed");
    expect(r.state.history.map((h) => h.nodeId)).not.toContain("execute");
  });
});

describe("mensagens", () => {
  it("retoma o processo quando a mensagem chega", () => {
    const model = parseBpmn(`<definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL"><process id="p">
      <startEvent id="s"/><intermediateCatchEvent id="m"><messageEventDefinition messageRef="customer.replied"/></intermediateCatchEvent>
      <endEvent id="e"/><sequenceFlow id="f1" sourceRef="s" targetRef="m"/><sequenceFlow id="f2" sourceRef="m" targetRef="e"/></process></definitions>`);
    const r = startInstance(model);
    expect(r.effects[0]).toMatchObject({ kind: "awaitMessage", messageName: "customer.replied" });
    expect(deliverMessage(model, r.state, "other").state.status).toBe("running");
    const done = deliverMessage(model, r.state, "customer.replied", { reply: "ok" });
    expect(done.state.status).toBe("completed");
    expect(done.state.variables).toEqual({ reply: "ok" });
  });
});
