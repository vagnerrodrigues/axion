import { describe, expect, it } from "vitest";
import {
  BpmnValidationError, buildBpmn, checkFlow, completeToken, FLOW_LOCALES, FlowEngineError, listTemplates, parseBpmn, render, startInstance, TEMPLATE_KEYS, triggerMatches,
} from "../src/index.js";

const wrap = (body: string, extra = "") => `<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:axion="https://axion.dev/bpmn">${extra}<bpmn:process id="p">${body}</bpmn:process></bpmn:definitions>`;
const issues = (xml: string) => { try { return checkFlow(parseBpmn(xml)).issues; } catch (e) { return (e as BpmnValidationError).issues; } };

describe("modelos prontos", () => {
  for (const locale of FLOW_LOCALES) for (const t of listTemplates(locale)) {
    it(`${t.key} (${locale}) é publicável e tem diagrama de todos os nós`, () => {
      const model = parseBpmn(t.xml);
      const r = checkFlow(model);
      expect(r.issues).toEqual([]);
      expect(r.trigger).not.toBeNull();
      for (const id of [...Object.keys(model.nodes), ...Object.keys(model.flows)]) expect(t.xml).toContain(`bpmnElement="${id}"`);
    });
  }
  it("cobre todas as chaves", () => expect(listTemplates("en").map((t) => t.key)).toEqual([...TEMPLATE_KEYS]));
});

describe("leitura do XML", () => {
  it("decodifica entidades em condição e configuração, e resolve o nome da mensagem", () => {
    const m = parseBpmn(buildBpmn({ id: "p", name: 'A & "B"', nodes: [
      { id: "S", kind: "start", at: [0, 0], trigger: "ticket.created", config: { condition: '${ticket.priority == "high" && ticket.number < 5}' } },
      { id: "M", kind: "message", at: [1, 0], message: "customer.replied", timeout: "P1D" }, { id: "E", kind: "end", at: [2, 0] },
    ], flows: [{ from: "S", to: "M" }, { from: "M", to: "E" }] }));
    expect(m.name).toBe('A & "B"');
    expect(m.nodes.S!.config).toEqual({ condition: '${ticket.priority == "high" && ticket.number < 5}' });
    expect(m.nodes.M).toMatchObject({ messageName: "customer.replied", timeout: "P1D" });
    const r = startInstance(m, {}, new Date("2026-12-24T12:00:00Z"));
    expect(r.effects).toEqual([{ kind: "awaitMessage", tokenId: "t1", nodeId: "M", messageName: "customer.replied", timeoutAt: "2026-12-25T12:00:00.000Z" }]);
  });
  it("não decodifica duas vezes nem aceita DOCTYPE", () => {
    const m = parseBpmn(wrap(`<bpmn:startEvent id="s" name="&amp;lt;"/><bpmn:endEvent id="e"/><bpmn:sequenceFlow id="f" sourceRef="s" targetRef="e"/>`));
    expect(m.nodes.s!.name).toBe("&lt;");
    expect(issues(`<!DOCTYPE x [<!ENTITY a "b">]>${wrap("")}`)).toEqual([{ code: "invalid_xml", detail: "DOCTYPE" }]);
    expect(issues("<a><b></a>")[0]).toMatchObject({ code: "invalid_xml" });
  });
});

describe("validação do catálogo", () => {
  it("aponta o nó e o código de cada problema", () => {
    const xml = wrap(`<bpmn:startEvent id="s"/><bpmn:serviceTask id="a" axion:taskType="shell"/>
      <bpmn:serviceTask id="b" axion:taskType="ticket.update" axion:config="{}"/><bpmn:userTask id="u" axion:config="{&quot;assignee&quot;:&quot;requester&quot;}"/>
      <bpmn:serviceTask id="c" axion:taskType="notify" axion:config="{oops"/><bpmn:endEvent id="e"/>
      ${["s:a", "a:b", "b:u", "u:e"].map((x, i) => `<bpmn:sequenceFlow id="f${i}" sourceRef="${x.split(":")[0]}" targetRef="${x.split(":")[1]}"/>`).join("")}`);
    expect(issues(xml).map((i) => [i.nodeId, i.code])).toEqual(expect.arrayContaining([["c", "invalid_config"]]));
    const ok = xml.replace(/<bpmn:serviceTask id="c"[^>]*\/>/, "");
    expect(issues(ok).map((i) => [i.nodeId, i.code])).toEqual([["s", "trigger_required"], ["a", "action_required"], ["b", "invalid_config"], ["u", "invalid_config"]]);
  });
  it("gateway com duas saídas exige condição e saída padrão", () => {
    const xml = wrap(`<bpmn:startEvent id="s"/><bpmn:exclusiveGateway id="g"/><bpmn:endEvent id="e1"/><bpmn:endEvent id="e2"/>
      <bpmn:sequenceFlow id="f0" sourceRef="s" targetRef="g"/><bpmn:sequenceFlow id="f1" sourceRef="g" targetRef="e1"/><bpmn:sequenceFlow id="f2" sourceRef="g" targetRef="e2"/>`);
    expect(issues(xml).map((i) => [i.nodeId, i.code])).toEqual([["g", "default_required"], ["f1", "condition_required"], ["f2", "condition_required"]]);
  });
});

describe("gatilhos", () => {
  const ticket = { priority: "high", type: "incident", teamId: null };
  it("filtra por campo, transição, origem da mensagem e condição", () => {
    const m = (type: string, config: Record<string, unknown>, event: Record<string, unknown> = {}) => triggerMatches(type, config, { ticket, event });
    expect(m("ticket.created", { filter: { priority: ["high"] } })).toBe(true);
    expect(m("ticket.created", { filter: { priority: ["low"] } })).toBe(false);
    expect(m("ticket.created", { filter: { priority: [] } })).toBe(true);
    // A categoria escolhida vale para os serviços abaixo dela, e não o contrário.
    const service = { ...ticket, categoryId: "compras", categoryIds: ["compras", "sap"] };
    const byCategory = (id: string) => triggerMatches("ticket.created", { filter: { categoryId: [id] } }, { ticket: service, event: {} });
    expect([byCategory("sap"), byCategory("compras"), byCategory("pedido")]).toEqual([true, true, false]);
    expect(m("ticket.status_changed", { to: ["resolved"] }, { from: "open", to: "closed" })).toBe(false);
    expect(m("ticket.updated", { fields: ["priority"] }, { changes: { teamId: {} } })).toBe(false);
    expect(m("ticket.message_added", { from: "any", visibility: "any" }, { from: "system", visibility: "public" })).toBe(false);
    expect(m("sla.breached", { kind: "resolution" }, { kind: "first_response" })).toBe(false);
    expect(m("ticket.created", { condition: '${ticket.priority == "low"}' })).toBe(false);
  });
});

it("render troca só caminhos conhecidos e não alcança protótipo", () => {
  expect(render("#{{ticket.number}} {{ ticket.x }}{{a b}}", { ticket: { number: 7 } })).toBe("#7 {{a b}}");
  expect(() => render("{{ticket.constructor}}", { ticket: {} })).toThrow();
});

it("laço que passa por ação sem fim é barrado", () => {
  const m = parseBpmn(wrap(`<bpmn:startEvent id="s"/><bpmn:serviceTask id="a"/><bpmn:exclusiveGateway id="g" default="back"/><bpmn:endEvent id="e"/>
    <bpmn:sequenceFlow id="f0" sourceRef="s" targetRef="a"/><bpmn:sequenceFlow id="f1" sourceRef="a" targetRef="g"/>
    <bpmn:sequenceFlow id="back" sourceRef="g" targetRef="a"/><bpmn:sequenceFlow id="out" sourceRef="g" targetRef="e"><bpmn:conditionExpression>\${done}</bpmn:conditionExpression></bpmn:sequenceFlow>`));
  let r = startInstance(m);
  expect(() => { for (let i = 0; i < 2000; i++) r = completeToken(m, r.state, r.state.tokens[0]!.id); }).toThrow(FlowEngineError);
});

describe("fluxo iniciado por webhook", () => {
  const xml = (config: object, first: "ticket.create" | "notify") => buildBpmn({ id: "p", name: "Hook", nodes: [
    { id: "S", kind: "start", at: [0, 0], trigger: "webhook.received", config: config as Record<string, unknown> },
    { id: "A", kind: "action", at: [1, 0], action: first, config: first === "notify" ? { to: ["managers"], title: "x" } : { subject: "{{event.body.title}}" } },
    { id: "B", kind: "action", at: [2, 0], action: "ticket.comment", config: { body: "oi" } }, { id: "E", kind: "end", at: [3, 0] },
  ], flows: [{ from: "S", to: "A" }, { from: "A", to: "B" }, { from: "B", to: "E" }] });
  it("etapa de chamado exige um chamado antes: aberto pelo fluxo ou ligado pelo gatilho", () => {
    expect(issues(xml({}, "notify"))).toEqual([{ code: "ticket_required", nodeId: "B" }]);
    expect(issues(xml({}, "ticket.create"))).toEqual([]);
    expect(issues(xml({ ticketNumber: "{{event.body.ticket}}" }, "notify"))).toEqual([]);
  });
});
