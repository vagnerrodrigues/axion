import { describe, expect, it } from "vitest";
import { buildBpmn, checkFlow, flowReferences, formSchema, ownerOf, parseBpmn, templateXml, validateForm } from "../src/index.js";

const TEAM = "0f0f0f0f-0000-4000-8000-000000000001";
const PERSON = "0f0f0f0f-0000-4000-8000-000000000002";
const draw = (assignee: string, lane = "manager") => buildBpmn({ id: "P", name: "P",
  lanes: [{ id: "L1", name: "Pede", rows: 1, assignee: "starter" }, { id: "L2", name: "Faz", rows: 1, assignee: lane }],
  nodes: [{ id: "S", kind: "start", at: [0, 0], trigger: "form.submitted" }, { id: "T", kind: "task", at: [1, 1], config: { assignee } }, { id: "E", kind: "end", at: [2, 0] }],
  flows: [{ from: "S", to: "T" }, { from: "T", to: "E" }] });

describe("raias", () => {
  it("a etapa conhece a raia, e o dono da raia responde por ela", () => {
    const m = parseBpmn(draw("lane", `team:${TEAM}`));
    expect(checkFlow(m, "process").issues).toEqual([]);
    expect(m.nodes.T!.lane).toBe("L2");
    expect(m.nodes.S!.lane).toBe("L1");
    expect(ownerOf(m, m.nodes.T!)).toBe(`team:${TEAM}`);
    expect(flowReferences(m)).toEqual([{ nodeId: "L2", kind: "team", id: TEAM }]);
  });

  it("dono próprio da etapa vale mais que o da raia", () => {
    const m = parseBpmn(draw(PERSON));
    checkFlow(m);
    expect(ownerOf(m, m.nodes.T!)).toBe(PERSON);
    expect(flowReferences(m)).toEqual([{ nodeId: "T", kind: "member", id: PERSON }]);
  });

  it("raia sem dono só é problema para quem depende dela", () => {
    const xml = (a: string) => draw(a).replace('id="L2" name="Faz" axion:config="{&quot;assignee&quot;:&quot;manager&quot;}"', 'id="L2" name="Faz"');
    expect(checkFlow(parseBpmn(xml("lane"))).issues).toEqual([{ code: "lane_owner_required", nodeId: "L2", detail: undefined }]);
    expect(checkFlow(parseBpmn(xml("manager"))).issues).toEqual([]);
    expect(checkFlow(parseBpmn(draw("lane", "qualquer"))).issues[0]).toMatchObject({ code: "invalid_config", nodeId: "L2" });
  });

  it("raia dentro de raia: vale a de dentro", () => {
    const xml = draw("lane").replace("<bpmn:flowNodeRef>T</bpmn:flowNodeRef></bpmn:lane>",
      '<bpmn:flowNodeRef>T</bpmn:flowNodeRef><bpmn:childLaneSet id="C"><bpmn:lane id="L3" axion:config="{&quot;assignee&quot;:&quot;admin&quot;}"><bpmn:flowNodeRef>T</bpmn:flowNodeRef></bpmn:lane></bpmn:childLaneSet></bpmn:lane>');
    const m = parseBpmn(xml);
    expect(ownerOf(m, m.nodes.T!)).toBe("admin");
  });

  it("dois processos no mesmo arquivo são recusados, em vez de rodar só o primeiro", () => {
    const xml = draw("lane").replace("</bpmn:process>", '</bpmn:process><bpmn:process id="P2"><bpmn:startEvent id="S2" /></bpmn:process>');
    expect(() => parseBpmn(xml)).toThrow(/one_pool/);
  });

  it("nos modelos, toda etapa está em uma raia", () => {
    for (const k of ["process_blank", "purchase_request"] as const) {
      const m = parseBpmn(templateXml(k, "pt-BR"));
      expect(checkFlow(m, "process").issues).toEqual([]);
      expect(Object.values(m.nodes).filter((n) => !n.lane)).toEqual([]);
    }
  });
});

describe("campo de arquivo", () => {
  const form = formSchema.parse([{ key: "nota", label: "Nota", type: "file", required: true }]);
  it("aceita ids ou registros, sem repetir, e recusa o resto", () => {
    expect(validateForm(form, { nota: [{ id: TEAM, name: "a.pdf" }, TEAM, PERSON] })).toEqual({ data: { nota: [TEAM, PERSON] }, errors: [] });
    expect(validateForm(form, {}).errors).toEqual([{ field: "nota", code: "required" }]);
    for (const bad of ["x", ["x"], [1], { id: TEAM }]) expect(validateForm(form, { nota: bad }).errors).toEqual([{ field: "nota", code: "invalid" }]);
    expect(validateForm(form, { nota: Array.from({ length: 11 }, (_, i) => TEAM.replace(/.$/, i.toString(16))) }).errors[0]).toMatchObject({ code: "max", detail: 10 });
  });
});
