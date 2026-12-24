import { ACTIONS, type ActionType, type TriggerType } from "./catalog.js";

/** Monta um BPMN 2.0 com diagrama (posições), a partir de uma descrição curta. Usado pelos modelos prontos. */
export interface BuildNode {
  id: string;
  kind: "start" | "end" | "task" | "action" | "call" | "xor" | "and" | "timer" | "message";
  name?: string;
  /** Coluna e linha na grade do diagrama. */
  at: [col: number, row: number];
  trigger?: TriggerType;
  action?: ActionType;
  config?: Record<string, unknown>;
  duration?: string;
  message?: string;
  timeout?: string;
}
/** `side`: o gateway sai pela lateral e desce ou sobe em cima do destino, quando embaixo dele já há outro caminho. */
export interface BuildFlow { from: string; to: string; name?: string; when?: string; default?: boolean; side?: boolean }
/** Raia: ocupa `rows` linhas da grade, na ordem em que aparece. */
export interface BuildLane { id: string; name: string; rows: number; assignee: string }

const TAG = { start: "startEvent", end: "endEvent", task: "userTask", action: "serviceTask", call: "callActivity", xor: "exclusiveGateway", and: "parallelGateway", timer: "intermediateCatchEvent", message: "intermediateCatchEvent" } as const;
const SIZE = { start: [36, 36], end: [36, 36], timer: [36, 36], message: [36, 36], xor: [50, 50], and: [50, 50], task: [130, 80], action: [130, 80], call: [130, 80] } as const;
const COL = 190, ROW = 140, X0 = 160, Y0 = 120;

export const escapeXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const attr = (k: string, v?: string) => (v === undefined || v === "" ? "" : ` ${k}="${escapeXml(v)}"`);

export function buildBpmn(p: { id: string; name: string; nodes: BuildNode[]; flows: BuildFlow[]; lanes?: BuildLane[] }): string {
  const fid = (i: number) => `Flow_${i + 1}`;
  const byId = new Map(p.nodes.map((n) => [n.id, n]));
  const msgs = [...new Set(p.nodes.filter((n) => n.message).map((n) => n.message!))];
  const center = (n: BuildNode) => [X0 + n.at[0] * COL, Y0 + n.at[1] * ROW] as const;

  // Há etapas entre as duas na mesma linha: a seta passa por cima em vez de atravessá-las.
  const jumps = (f: BuildFlow) => {
    const [a, b] = [byId.get(f.from)!.at, byId.get(f.to)!.at];
    return a[1] === b[1] && p.nodes.some((n) => n.at[1] === a[1] && n.at[0] > Math.min(a[0], b[0]) && n.at[0] < Math.max(a[0], b[0]));
  };

  const nodes = p.nodes.map((n) => {
    if (n.action && !ACTIONS[n.action]) throw new Error(`ação desconhecida: ${n.action}`);
    const def = p.flows.findIndex((f) => f.from === n.id && f.default);
    const attrs = attr("id", n.id) + attr("name", n.name) + attr("axion:trigger", n.trigger) + attr("axion:taskType", n.action)
      + attr("axion:timeout", n.timeout) + (n.config ? attr("axion:config", JSON.stringify(n.config)) : "") + (def >= 0 ? attr("default", fid(def)) : "");
    const links = [
      ...p.flows.flatMap((f, i) => (f.to === n.id ? [`<bpmn:incoming>${fid(i)}</bpmn:incoming>`] : [])),
      ...p.flows.flatMap((f, i) => (f.from === n.id ? [`<bpmn:outgoing>${fid(i)}</bpmn:outgoing>`] : [])),
    ].join("");
    const event = n.kind === "timer" ? `<bpmn:timerEventDefinition id="${n.id}_def"><bpmn:timeDuration xsi:type="bpmn:tFormalExpression">${n.duration}</bpmn:timeDuration></bpmn:timerEventDefinition>`
      : n.kind === "message" ? `<bpmn:messageEventDefinition id="${n.id}_def" messageRef="Message_${msgs.indexOf(n.message!) + 1}" />` : "";
    return `    <bpmn:${TAG[n.kind]}${attrs}>${links}${event}</bpmn:${TAG[n.kind]}>`;
  });
  const flows = p.flows.map((f, i) => `    <bpmn:sequenceFlow id="${fid(i)}"${attr("name", f.name)} sourceRef="${f.from}" targetRef="${f.to}">${
    f.when ? `<bpmn:conditionExpression xsi:type="bpmn:tFormalExpression">${escapeXml(`\${${f.when}}`)}</bpmn:conditionExpression>` : ""}</bpmn:sequenceFlow>`);
  const shapes = p.nodes.map((n) => {
    const [cx, cy] = center(n);
    const [w, h] = SIZE[n.kind];
    const label = !["task", "action", "call"].includes(n.kind) && n.name ? `<bpmndi:BPMNLabel><dc:Bounds x="${p.flows.some((f) => f.from === n.id && (jumps(f) || (n.kind === "xor" && !f.side && byId.get(f.to)!.at[1] < n.at[1]))) ? cx - 118 : cx - 55}" y="${n.kind === "xor" ? cy - h / 2 - 22 : cy + h / 2 + 6}" width="110" height="28" /></bpmndi:BPMNLabel>` : "";
    return `      <bpmndi:BPMNShape id="${n.id}_di" bpmnElement="${n.id}"${n.kind === "xor" ? ' isMarkerVisible="true"' : ""}><dc:Bounds x="${cx - w / 2}" y="${cy - h / 2}" width="${w}" height="${h}" />${label}</bpmndi:BPMNShape>`;
  });
  const edges = p.flows.map((f, i) => {
    const a = byId.get(f.from)!, b = byId.get(f.to)!;
    const [ax, ay] = center(a), [bx, by] = center(b);
    const [aw, ah] = SIZE[a.kind], [bw, bh] = SIZE[b.kind];
    const over = jumps(f);
    const pts = over ? [[ax, ay - ah / 2], [ax, ay - 85], [bx, ay - 85], [bx, by - bh / 2]]
      : ay === by ? [[ax + aw / 2, ay], [bx - bw / 2, by]]
      // Mudança de linha: gateway desce/sobe antes; tarefa anda e entra por cima/baixo do destino.
      : ax === bx ? [[ax, ay + (by > ay ? ah / 2 : -ah / 2)], [bx, by + (ay > by ? bh / 2 : -bh / 2)]]
      : (a.kind === "xor" || a.kind === "and") && !f.side ? [[ax, ay + (by > ay ? ah / 2 : -ah / 2)], [ax, by], [bx + (bx < ax ? bw / 2 : -bw / 2), by]]
      : [[bx < ax ? ax - aw / 2 : ax + aw / 2, ay], [bx, ay], [bx, by + (ay > by ? bh / 2 : -bh / 2)]];
    const label = f.name ? `<bpmndi:BPMNLabel><dc:Bounds x="${ax !== bx && bx < ax && pts.length > 2 ? ax - 98 : pts[0]![0]! + 8}" y="${over ? ay - 103 : ay === by || f.side ? ay - 22 : ax === bx || pts[1]![1] !== by ? (ay + by) / 2 - 10 : by - 22}" width="90" height="14" /></bpmndi:BPMNLabel>` : "";
    return `      <bpmndi:BPMNEdge id="${fid(i)}_di" bpmnElement="${fid(i)}">${pts.map(([x, y]) => `<di:waypoint x="${x}" y="${y}" />`).join("")}${label}</bpmndi:BPMNEdge>`;
  });
  let top = Y0 - ROW / 2;
  const lanes = (p.lanes ?? []).map((l) => {
    const y = top, h = l.rows * ROW;
    top += h;
    const row = (y - Y0 + ROW / 2) / ROW;
    return { ...l, y, h, refs: p.nodes.filter((n) => n.at[1] >= row && n.at[1] < row + l.rows).map((n) => n.id) };
  });
  const left = X0 - 130, width = Math.max(...p.nodes.map((n) => n.at[0])) * COL + 230;
  const laneSet = !lanes.length ? "" : `    <bpmn:laneSet id="Lanes">${lanes.map((l) => `<bpmn:lane id="${l.id}"${attr("name", l.name)}${attr("axion:config", JSON.stringify({ assignee: l.assignee }))}>${l.refs.map((r) => `<bpmn:flowNodeRef>${r}</bpmn:flowNodeRef>`).join("")}</bpmn:lane>`).join("")}</bpmn:laneSet>\n`;
  const pool = !lanes.length ? "" : `      <bpmndi:BPMNShape id="Pool_di" bpmnElement="Pool" isHorizontal="true"><dc:Bounds x="${left}" y="${Y0 - ROW / 2}" width="${width}" height="${top - Y0 + ROW / 2}" /></bpmndi:BPMNShape>\n${
    lanes.map((l) => `      <bpmndi:BPMNShape id="${l.id}_di" bpmnElement="${l.id}" isHorizontal="true"><dc:Bounds x="${left + 30}" y="${l.y}" width="${width - 30}" height="${l.h}" /></bpmndi:BPMNShape>\n`).join("")}`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" xmlns:di="http://www.omg.org/spec/DD/20100524/DI" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:axion="https://axion.dev/bpmn" id="Definitions_1" targetNamespace="https://axion.dev/flows">
${msgs.map((m, i) => `  <bpmn:message id="Message_${i + 1}" name="${escapeXml(m)}" />\n`).join("")}${lanes.length ? `  <bpmn:collaboration id="Collaboration_1"><bpmn:participant id="Pool"${attr("name", p.name)} processRef="${p.id}" /></bpmn:collaboration>\n` : ""}  <bpmn:process id="${p.id}"${attr("name", p.name)} isExecutable="true">
${laneSet}${[...nodes, ...flows].join("\n")}
  </bpmn:process>
  <bpmndi:BPMNDiagram id="Diagram_1">
    <bpmndi:BPMNPlane id="Plane_1" bpmnElement="${lanes.length ? "Collaboration_1" : p.id}">
${pool}${[...shapes, ...edges].join("\n")}
    </bpmndi:BPMNPlane>
  </bpmndi:BPMNDiagram>
</bpmn:definitions>
`;
}
