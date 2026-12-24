import { describe, expect, it } from "vitest";
import { buildBpmn, listTemplates, parseBpmn, publicXml, templateXml } from "../src/index.js";

const xml = buildBpmn({
  id: "p", name: "Compra & <aprovação>",
  lanes: [{ id: "L1", name: "Diretoria", rows: 1, assignee: "manager" }],
  nodes: [
    { id: "Start", kind: "start", at: [0, 0], trigger: "form.submitted", name: "Pedido", config: { title: "{{data.segredo}}" } },
    { id: "T", kind: "task", at: [1, 0], name: "Analisar \"já\"", config: { assignee: "lane", instructions: "Ver margem secreta", outcomes: [{ key: "ok", label: "Sim" }, { key: "no", label: "Não" }] } },
    { id: "G", kind: "xor", at: [2, 0], name: "Pode?" },
    { id: "E", kind: "end", at: [3, 0], name: "Fim" },
  ],
  flows: [{ from: "Start", to: "T" }, { from: "T", to: "G" }, { from: "G", to: "E", when: 'steps.T.outcome == "ok"', name: "Sim" }, { from: "G", to: "T", default: true }],
});
const ids = (x: string) => [...x.matchAll(/bpmnElement="([^"]+)"/g)].map((m) => m[1]).sort();

describe("desenho para quem é de fora", () => {
  it("mantém formas e nomes, sem configuração, condição nem gatilho", () => {
    const out = publicXml(xml);
    expect(out).not.toMatch(/axion:(?!\/)[a-zA-Z]+=|secreta|segredo|conditionExpression|outcome|manager|form\.submitted/);
    expect(ids(out)).toEqual(ids(xml));
    for (const n of ["Diretoria", "Compra &amp; &lt;aprovação&gt;", "Analisar &quot;já&quot;", "Pode?", "Fim"]) expect(out).toContain(n);
    expect(out.match(/<\w*:?waypoint/g)).toHaveLength(xml.match(/<\w*:?waypoint/g)!.length);
  });

  it("anotação, documentação, mensagem e atributo desconhecido não saem, nem a forma deles", () => {
    const dirty = xml.replace(/(<bpmn:process [^>]*>)/, '$1<bpmn:documentation>nota interna</bpmn:documentation><bpmn:textAnnotation id="Ann"><bpmn:text>cliente difícil</bpmn:text></bpmn:textAnnotation><bpmn:association id="As" sourceRef="T" targetRef="Ann" />')
      .replace(/(<bpmndi:BPMNPlane [^>]*>)/, '$1<bpmndi:BPMNShape id="Ann_di" bpmnElement="Ann"><dc:Bounds x="1" y="1" width="9" height="9" /></bpmndi:BPMNShape>')
      .replace('id="T"', 'id="T" foo:x="oculto" xmlns:foo="urn:foo"').replace("<bpmndi:BPMNDiagram", '<bpmn:message id="M" name="customer.replied" /><!-- comentário --><bpmndi:BPMNDiagram');
    expect(dirty).toMatch(/cliente difícil/); expect(dirty).toMatch(/Ann_di/); expect(dirty).toMatch(/oculto/);
    expect(publicXml(dirty)).not.toMatch(/interna|difícil|Ann|oculto|replied|comentário|foo/);
  });

  it("vale para todos os modelos prontos e continua sendo um desenho lido pelo parser", () => {
    for (const t of listTemplates("pt-BR")) {
      const src = templateXml(t.key, "pt-BR"), out = publicXml(src);
      expect(out).not.toMatch(/axion:[a-zA-Z]+=/);
      expect(ids(out), t.key).toEqual(ids(src));
    }
    // Sem as condições o motor recusaria executá-lo: serve só para mostrar.
    expect(() => parseBpmn(publicXml(xml))).toThrow(/condition_required/);
  });
});
