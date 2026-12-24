import { describe, expect, it } from "vitest";
import { completeToken, listTemplates, parseBpmn, startInstance, trailOf, type InstanceState } from "../src/index.js";

const m = parseBpmn(listTemplates("pt-BR").find((t) => t.key === "proposal_approval")!.xml);
const id = (from: string, to: string) => Object.values(m.flows).find((f) => f.source === from && f.target === to)!.id;
/** Responde as etapas na ordem e devolve o histórico inteiro e onde parou. */
function play(answers: Record<string, unknown>[]) {
  let s: InstanceState = startInstance(m, { data: { desconto: 5 } }).state;
  for (const steps of answers) s = completeToken(m, s, s.tokens[0]!.id, { steps }).state;
  return { entered: s.history, at: s.tokens.map((t) => t.nodeId) };
}

describe("caminho do caso no desenho", () => {
  it("só o ramo escolhido entra, e a última seta leva aonde está parado", () => {
    const { entered, at } = play([{ Manager: { outcome: "approved" } }]);
    expect(trailOf(m, entered, at)).toEqual({ done: [id("Start", "Manager"), id("Manager", "Decision"), id("Decision", "Limit")], now: [id("Limit", "Send")], nodes: ["Start", "Manager", "Decision", "Limit", "Send"], at: ["Send"] });
  });
  it("devolução: a volta é percorrida e a espera é a da última entrada", () => {
    const { entered, at } = play([{ Manager: { outcome: "fix" } }, {}]);
    const t = trailOf(m, entered, at);
    expect(t.now).toEqual([id("Fix", "Manager")]);
    expect(t.done).toEqual([id("Start", "Manager"), id("Manager", "Decision"), id("Decision", "Fix")]);
  });
  it("caso antigo, sem a seta registrada, chega ao mesmo caminho", () => {
    for (const a of [[{ Manager: { outcome: "approved" } }], [{ Manager: { outcome: "fix" } }, {}], [{ Manager: { outcome: "rejected" } }]]) {
      const { entered, at } = play(a);
      expect(trailOf(m, entered.map((x) => ({ nodeId: x.nodeId })), at)).toEqual(trailOf(m, entered, at));
    }
  });
  it("em paralelo e terminado", () => {
    const o = parseBpmn(listTemplates("pt-BR").find((t) => t.key === "client_onboarding")!.xml);
    let s = startInstance(o).state;
    const next = () => { s = completeToken(o, s, s.tokens[0]!.id).state; };
    next();
    expect(trailOf(o, s.history, s.tokens.map((t) => t.nodeId)).now).toHaveLength(3);
    next();
    // Um ramo chegou à junção e espera os outros: a seta dele está percorrida, sem ponto parado.
    expect(trailOf(o, s.history, s.tokens.map((t) => t.nodeId))).toMatchObject({ at: ["Access", "Survey"] });
    while (s.tokens.length) next();
    const t = trailOf(o, s.history, []);
    expect([t.done.length, t.now.length]).toEqual([Object.keys(o.flows).length, 0]);
  });
});
