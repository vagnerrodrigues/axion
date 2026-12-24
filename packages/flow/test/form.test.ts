import { describe, expect, it } from "vitest";
import { buildBpmn, checkFlow, completeToken, evaluate, formOf, formSchema, formTotals, mergeForm, parseBpmn, processFields, startInstance, templateXml, validateForm, type FormField } from "../src/index.js";

const f = (x: object) => formSchema.parse([{ key: "a", label: "A", ...x }]);
const code = (form: FormField[], v: unknown) => validateForm(form, { a: v }).errors.map((e) => `${e.field}:${e.code}`);

describe("validação dos campos", () => {
  it("cada tipo aceita só o que é dele", () => {
    expect(validateForm(f({ type: "money" }), { a: 10.005 }).data.a).toBe(10.01);
    expect(code(f({ type: "money", min: 1, max: 5 }), 6)).toEqual(["a:max"]);
    expect(code(f({ type: "number" }), "5")).toEqual(["a:invalid"]);
    expect(code(f({ type: "date" }), "2026-02-30")).toEqual(["a:invalid"]);
    expect(code(f({ type: "date" }), "2028-02-29")).toEqual([]);
    expect(code(f({ type: "select", options: ["x"] }), "y")).toEqual(["a:invalid"]);
    expect(validateForm(f({ type: "multiselect", options: ["x", "y"] }), { a: ["y", "x"] }).data.a).toEqual(["x", "y"]);
    expect(code(f({ type: "person" }), "joao")).toEqual(["a:invalid"]);
    expect(code(f({ type: "boolean", required: true }), false)).toEqual(["a:required"]);
    expect(code(f({ type: "text", required: true }), "   ")).toEqual(["a:required"]);
    expect(code(f({ type: "text" }), "x".repeat(301))).toEqual(["a:too_long"]);
  });
  it("formatos de texto, com CPF e CNPJ conferidos pelo dígito", () => {
    const fmt = (format: string, v: string) => code(f({ type: "text", format }), v).length === 0;
    expect([fmt("cpf", "529.982.247-25"), fmt("cpf", "529.982.247-24"), fmt("cpf", "111.111.111-11")]).toEqual([true, false, false]);
    expect([fmt("cnpj", "11.222.333/0001-81"), fmt("cnpj", "12.ABC.345/01DE-35"), fmt("cnpj", "11.222.333/0001-82")]).toEqual([true, true, false]);
    expect([fmt("email", "a@b.co"), fmt("email", "a@b"), fmt("url", "https://x.co"), fmt("url", "javascript:alert(1)"), fmt("phone", "+55 (11) 99999-0000"), fmt("phone", "12")]).toEqual([true, false, true, false, true, false]);
  });
  it("tabela confere célula a célula e soma as colunas de valor", () => {
    const form = f({ type: "table", required: true, columns: [{ key: "item", label: "Item", type: "text", required: true }, { key: "valor", label: "Valor", type: "money" }] });
    expect(code(form, [{ item: "", valor: "1" }, { item: "x", z: 1 }])).toEqual(["a.0.item:required", "a.0.valor:invalid", "a.1.z:unknown"]);
    expect(code(form, [])).toEqual(["a:required"]);
    const { data, errors } = validateForm(form, { a: [{ item: "x", valor: 0.1 }, { item: "y", valor: 0.2 }, { item: "z" }] });
    expect(errors).toEqual([]);
    expect(formTotals(form, data)).toEqual({ a: { valor: 0.3 } });
  });
  it("campo desconhecido é recusado e obrigatório pode ser dispensado", () => {
    expect(validateForm(f({ type: "text", required: true }), { b: 1 }).errors.map((e) => e.code)).toEqual(["unknown", "required"]);
    expect(validateForm(f({ type: "text", required: true }), {}, { required: false }).errors).toEqual([]);
  });
  it("definição inválida não passa", () => {
    for (const x of [{ type: "select" }, { type: "number", min: 5, max: 1 }, { type: "text", key: "constructor" }, { type: "text", key: "Ação" }, { type: "select", options: ["a", "a"] }, { type: "table", columns: [{ key: "a", label: "A", type: "select" }] }])
      expect(formSchema.safeParse([{ key: "a", label: "A", ...x }]).success, JSON.stringify(x)).toBe(false);
    expect(formSchema.safeParse([{ key: "a", label: "A", type: "text" }, { key: "a", label: "B", type: "text" }]).success).toBe(false);
  });
});

describe("processo com formulário", () => {
  const draw = (start: object, task: object, when = "data.valor > 5") => parseBpmn(buildBpmn({ id: "p", name: "P", nodes: [
    { id: "S", kind: "start", at: [0, 0], trigger: "form.submitted", config: start as never }, { id: "T", kind: "task", at: [1, 0], config: { assignee: "starter", ...task } },
    { id: "X", kind: "xor", at: [2, 0] }, { id: "E", kind: "end", at: [3, 0] }, { id: "E2", kind: "end", at: [3, 1] },
  ], flows: [{ from: "S", to: "T" }, { from: "T", to: "X" }, { from: "X", to: "E", when }, { from: "X", to: "E2", default: true }] }));
  const valor = { key: "valor", label: "Valor", type: "money" };
  const codes = (...a: Parameters<typeof draw>) => checkFlow(draw(...a), "process").issues.map((i) => `${i.nodeId}:${i.code}`);

  it("acusa chave com dois tipos, campo que não existe e gatilho de outro tipo de fluxo", () => {
    expect(codes({ form: [valor] }, {})).toEqual([]);
    expect(codes({ form: [valor] }, { form: [{ ...valor, type: "text" }] })).toEqual(["T:field_conflict"]);
    expect(codes({ form: [] }, {})).toEqual([expect.stringMatching(/:unknown_field$/)]);
    expect(codes({ form: [valor], title: "{{data.nada}}" }, {})).toEqual(["S:unknown_field"]);
    expect(codes({ form: [valor] }, {}, 'data.valor > 5 && "data.nada" == "x"')).toEqual([]);
    expect(codes({ form: [valor] }, {}, "totals.valor.x > 5")).toEqual([expect.stringMatching(/:unknown_field$/)]);
    expect(checkFlow(draw({ form: [valor] }, {}), "automation").issues.map((i) => i.code)).toEqual(["wrong_trigger"]);
  });
  it("campo vazio não conta como zero na comparação", () => {
    expect(evaluate("data.valor < 10", { data: { valor: null } })).toBe(false);
    expect(evaluate("data.valor >= 0", {})).toBe(false);
    expect(evaluate('data.dia <= "2026-12-31"', { data: { dia: "2026-12-24" } })).toBe(true);
  });
  it("solicitação de compra: devolve, corrige e o total define a alçada", () => {
    const m = parseBpmn(templateXml("purchase_request", "pt-BR"));
    checkFlow(m, "process");
    expect(processFields(m).map((x) => x.key)).toEqual(["assunto", "itens", "para_quando", "justificativa", "cotacoes", "fornecedor", "numero_pedido", "previsao_entrega", "comprovante"]);
    const form = formOf(m.nodes.Start);
    const fill = (valor: number) => validateForm(form, { assunto: "Notebook", justificativa: "novo", itens: [{ descricao: "n", quantidade: 1, valor }] }).data;
    const answer = (r: ReturnType<typeof startInstance>, node: string, outcome: string, extra = {}) =>
      completeToken(m, r.state, r.state.tokens[0]!.id, { steps: { ...(r.state.variables.steps as object), [node]: { outcome } }, ...extra });
    let r = startInstance(m, { steps: {}, ...mergeForm({}, form, fill(100)) });
    r = answer(r, "Manager", "fix");
    expect(r.state.tokens[0]!.nodeId).toBe("Fix");
    r = answer(r, "Fix", "done", mergeForm(r.state.variables, form, fill(9000)));
    r = answer(r, "Manager", "approved");
    expect(r.state.tokens[0]!.nodeId).toBe("Board");
    expect(answer(r, "Board", "approved").state.tokens[0]!.nodeId).toBe("Buy");
    expect(answer(r, "Board", "rejected").state.tokens[0]!.nodeId).toBe("TellNo");
  });
});
