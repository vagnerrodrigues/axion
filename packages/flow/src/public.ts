import { XMLBuilder, XMLParser } from "fast-xml-parser";

/** O que o desenho precisa para aparecer. Fora da lista não sai: configuração, condição, documentação, anotação, mensagem. */
const ELEMENTS = new Set([
  "definitions", "collaboration", "participant", "messageFlow", "process", "laneSet", "lane", "childLaneSet", "flowNodeRef",
  "startEvent", "endEvent", "userTask", "serviceTask", "callActivity", "exclusiveGateway", "parallelGateway", "intermediateCatchEvent",
  "timerEventDefinition", "messageEventDefinition", "sequenceFlow", "incoming", "outgoing",
  "BPMNDiagram", "BPMNPlane", "BPMNShape", "BPMNEdge", "BPMNLabel", "Bounds", "waypoint",
]);
const REFS = new Set(["flowNodeRef", "incoming", "outgoing"]); // os únicos com texto: apontam para um id
const ATTRS = new Set([
  "id", "name", "sourceRef", "targetRef", "processRef", "default", "bpmnElement", "targetNamespace", "isExecutable",
  "x", "y", "width", "height", "isHorizontal", "isExpanded", "isMarkerVisible",
]);

type Item = Record<string, unknown> & { ":@"?: Record<string, string> };
const local = (name: string) => name.replace(/^[^:]+:/, "");
const tagOf = (i: Item) => Object.keys(i).find((k) => k !== ":@")!;

/**
 * Desenho para mostrar a quem é de fora: formas, nomes das etapas, das raias e das setas. É uma lista do que sai, não do
 * que fica: atributo ou elemento novo no editor nasce escondido.
 */
export function publicXml(xml: string): string {
  // Entidades passam como vieram, nas duas direções.
  const options = { ignoreAttributes: false, attributeNamePrefix: "", preserveOrder: true, processEntities: false } as const;
  const doc = new XMLParser({ ...options, parseTagValue: false, parseAttributeValue: false }).parse(xml) as Item[];
  const hidden = new Set<string>();
  const walk = (list: Item[], inDrawing: boolean): Item[] => list.flatMap((i) => {
    const tag = tagOf(i);
    if (tag === "#text") return [];
    const name = local(tag);
    const attrs = i[":@"] ?? {};
    // A forma de uma anotação escondida não fica no desenho.
    if (!ELEMENTS.has(name) || (inDrawing && attrs.bpmnElement && hidden.has(attrs.bpmnElement))) { if (attrs.id) hidden.add(attrs.id); return []; }
    const kept = Object.fromEntries(Object.entries(attrs).filter(([k]) => ATTRS.has(k) || (name === "definitions" && k.startsWith("xmlns"))));
    const children = i[tag] as Item[];
    const body = REFS.has(name) ? children.filter((c) => tagOf(c) === "#text") : walk(children, inDrawing || name === "BPMNDiagram");
    return [{ [tag]: body, ":@": kept } as Item];
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLBuilder({ ...options, suppressEmptyNode: true }).build(walk(doc, false))}`;
}
