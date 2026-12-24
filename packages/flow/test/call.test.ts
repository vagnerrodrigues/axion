import { describe, expect, it } from "vitest";
import { buildBpmn, checkCall, checkFlow, completeToken, flowReferences, parseBpmn, processFields, startInstance, type FormField } from "../src/index.js";

const CHILD = "0f0f0f0f-0000-4000-8000-000000000009";
const f = (key: string, type = "text", more: object = {}) => ({ key, label: key, type, ...more }) as FormField;
const draw = (config: object) => parseBpmn(buildBpmn({ id: "P", name: "P", nodes: [
  { id: "S", kind: "start", at: [0, 0], trigger: "form.submitted", config: { form: [f("cliente"), f("valor", "money"), f("tipo", "select", { options: ["a"] })] } },
  { id: "C", kind: "call", at: [1, 0], name: "Comprar", config }, { id: "E", kind: "end", at: [2, 0] }], flows: [{ from: "S", to: "C" }, { from: "C", to: "E" }] }));

describe("subprocesso", () => {
  it("a etapa espera como as outras e o que ela traz de volta é dado do processo", () => {
    const m = draw({ flowId: CHILD, map: { assunto: "cliente" }, form: [f("pedido")] });
    expect(checkFlow(m, "process").issues).toEqual([]);
    expect(flowReferences(m)).toEqual([{ nodeId: "C", kind: "process", id: CHILD }]);
    expect(processFields(m).map((x) => x.key)).toEqual(["cliente", "valor", "tipo", "pedido"]);
    const r = startInstance(m);
    expect(r.effects).toEqual([{ kind: "call", tokenId: "t1", nodeId: "C", name: "Comprar" }]);
    expect(completeToken(m, r.state, "t1").state.status).toBe("completed");
  });
  it("só existe em processo e exige o processo escolhido", () => {
    expect(checkFlow(draw({}), "process").issues).toEqual([{ code: "invalid_config", nodeId: "C", detail: "flowId" }]);
    expect(checkFlow(draw({ flowId: CHILD }), "automation").issues.map((x) => x.code)).toContain("process_only");
  });
  it("confere o que vai e o que volta", () => {
    const child = { start: [f("assunto", "text", { required: true }), f("custo", "money"), f("obs", "textarea"), f("aviso", "info")], fields: [f("assunto"), f("pedido")] };
    const check = (config: object) => { const m = draw({ flowId: CHILD, ...config }); checkFlow(m, "process"); return checkCall(processFields(m), m.nodes.C!, child).map((x) => `${x.code}:${x.detail}`); };
    expect(check({ map: { assunto: "cliente", custo: "valor", obs: "tipo" }, form: [f("pedido")] })).toEqual([]);
    expect(check({})).toEqual(["call_field_required:assunto"]);
    expect(check({ map: { assunto: "sumiu", custo: "cliente" }, form: [f("pedido", "number"), f("outro")] })).toEqual(["call_field_required:assunto", "call_field_type:custo", "call_return_missing:pedido", "call_return_missing:outro"]);
  });
});
