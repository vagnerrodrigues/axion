import { XMLParser } from "fast-xml-parser";
import { evaluate } from "./expression.js";
import { parseDuration } from "./duration.js";
import type { FlowNode, Lane, NodeType, ProcessModel, SequenceFlow } from "./model.js";

/** Problema do desenho: código para a tela traduzir, nó para ela destacar e o detalhe técnico. */
export interface FlowIssue { code: string; nodeId?: string; detail?: string }

export class BpmnValidationError extends Error {
  readonly problems: string[];
  constructor(public readonly issues: FlowIssue[]) {
    const problems = issues.map((i) => [i.nodeId, i.code, i.detail].filter(Boolean).join(": "));
    super(`BPMN inválido:\n- ${problems.join("\n- ")}`);
    this.problems = problems;
  }
}

const SUPPORTED: Record<string, NodeType | "intermediateCatchEvent"> = {
  startEvent: "startEvent",
  endEvent: "endEvent",
  userTask: "userTask",
  serviceTask: "serviceTask",
  callActivity: "callActivity",
  exclusiveGateway: "exclusiveGateway",
  parallelGateway: "parallelGateway",
  intermediateCatchEvent: "intermediateCatchEvent",
};
const IGNORED = new Set(["sequenceFlow", "documentation", "extensionElements", "laneSet", "incoming", "outgoing", "textAnnotation", "association", "group"]);

const stripNs = (name: string) => name.replace(/^[^:]+:/, "");
const asArray = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

type XmlNode = Record<string, unknown>;

const NAMED: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
/** Só as entidades predefinidas do XML e as numéricas. Entidade declarada em DOCTYPE é recusada antes. */
const decode = (s: string) => s.replace(/&(?:#(\d{1,7})|#x([0-9a-fA-F]{1,6})|(lt|gt|amp|quot|apos));/g, (all, dec?: string, hex?: string, name?: string) => {
  if (name) return NAMED[name]!;
  const cp = dec ? Number(dec) : parseInt(hex!, 16);
  return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : all;
});

function textOf(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v === "string") return v.trim();
  if (typeof v === "object" && "#text" in (v as XmlNode)) return String((v as XmlNode)["#text"]).trim();
  return undefined;
}

/** Converte XML BPMN 2.0 em modelo executável e valida o subconjunto suportado. */
export function parseBpmn(xml: string, processId?: string): ProcessModel {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new BpmnValidationError([{ code: "invalid_xml", detail: "DOCTYPE" }]);
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@",
    removeNSPrefix: true,
    processEntities: false,
    allowBooleanAttributes: true,
    parseTagValue: false,
    parseAttributeValue: false,
    attributeValueProcessor: (_name, v) => decode(v),
    tagValueProcessor: (_name, v) => decode(v),
  });
  let doc: XmlNode;
  try { doc = parser.parse(xml, true) as XmlNode; } catch (e) { throw new BpmnValidationError([{ code: "invalid_xml", detail: (e as Error).message }]); }
  const definitions = doc["definitions"] as XmlNode | undefined;
  if (!definitions) throw new BpmnValidationError([{ code: "no_definitions" }]);
  const processes = asArray(definitions["process"] as XmlNode | XmlNode[]);
  const proc = processId ? processes.find((p) => p["@id"] === processId) : processes[0];
  if (!proc) throw new BpmnValidationError([{ code: "no_process" }]);

  const problems: FlowIssue[] = [];
  // Uma piscina por fluxo. As de fora (cliente, fornecedor) podem aparecer no desenho desde que sejam só a moldura.
  if (!processId && processes.slice(1).some((p) => p["startEvent"] || p["userTask"] || p["serviceTask"] || p["callActivity"])) problems.push({ code: "one_pool" });
  // <message id="M1" name="customer.replied">: o evento aponta para o id, o motor espera pelo nome.
  const messages = new Map(asArray(definitions["message"] as XmlNode | XmlNode[]).map((m) => [String(m["@id"] ?? ""), m["@name"] as string | undefined]));
  const nodes: Record<string, FlowNode> = {};
  const flows: Record<string, SequenceFlow> = {};

  const config = (raw: unknown, nodeId: string): Record<string, unknown> | undefined => {
    try {
      const c: unknown = JSON.parse(String(raw) || "{}");
      if (c === null || typeof c !== "object" || Array.isArray(c)) throw new Error("config");
      return c as Record<string, unknown>;
    } catch { problems.push({ code: "invalid_config", nodeId }); return undefined; }
  };

  for (const [rawKey, value] of Object.entries(proc)) {
    if (rawKey.startsWith("@") || rawKey === "#text") continue;
    const key = stripNs(rawKey);
    if (IGNORED.has(key)) continue;
    const kind = SUPPORTED[key];
    if (!kind) { problems.push(...asArray(value as XmlNode | XmlNode[]).map((el) => ({ code: "unsupported_element", nodeId: (el as XmlNode | null)?.["@id"] as string | undefined, detail: `<${key}>` }))); continue; }
    for (const el of asArray(value as XmlNode | XmlNode[])) {
      const id = String(el["@id"] ?? "");
      if (!id) { problems.push({ code: "missing_id", detail: `<${key}>` }); continue; }
      let type: NodeType;
      const node: Partial<FlowNode> = { id, name: el["@name"] as string | undefined, incoming: [], outgoing: [] };
      if (kind === "intermediateCatchEvent") {
        const timer = el["timerEventDefinition"] as XmlNode | undefined;
        const message = el["messageEventDefinition"] as XmlNode | undefined;
        if (timer) {
          type = "timerEvent";
          node.timerDuration = textOf(timer["timeDuration"]);
          if (!node.timerDuration) problems.push({ code: "timer_without_duration", nodeId: id });
          else { try { parseDuration(node.timerDuration); } catch { problems.push({ code: "invalid_duration", nodeId: id, detail: node.timerDuration }); } }
        } else if (message) {
          type = "messageEvent";
          node.messageName = messages.get(String(message["@messageRef"] ?? "")) ?? (message["@messageRef"] as string | undefined) ?? (el["@name"] as string | undefined);
          if (!node.messageName) problems.push({ code: "message_without_name", nodeId: id });
          node.timeout = (el["@timeout"] as string | undefined) || undefined;
          if (node.timeout) { try { parseDuration(node.timeout); } catch { problems.push({ code: "invalid_duration", nodeId: id, detail: node.timeout }); } }
        } else {
          problems.push({ code: "unsupported_event", nodeId: id });
          continue;
        }
      } else {
        type = kind;
      }
      if (el["@config"] !== undefined) {
        node.config = config(el["@config"], id);
      }
      if (type === "startEvent") node.taskType = el["@trigger"] as string | undefined;
      if (type === "serviceTask") node.taskType = (el["@taskType"] as string | undefined) ?? "noop";
      if (type === "userTask") node.assignee = el["@assignee"] as string | undefined;
      if (type === "exclusiveGateway") node.defaultFlow = el["@default"] as string | undefined;
      if (nodes[id]) problems.push({ code: "duplicate_id", nodeId: id });
      nodes[id] = { ...(node as FlowNode), type };
    }
  }

  const lanes: Record<string, Lane> = {};
  const readLanes = (set: unknown) => {
    for (const el of asArray((set as XmlNode | undefined)?.["lane"] as XmlNode | XmlNode[])) {
      const id = String(el["@id"] ?? "");
      if (!id) continue;
      lanes[id] = { id, name: el["@name"] as string | undefined };
      if (el["@config"] !== undefined) lanes[id].config = config(el["@config"], id);
      for (const ref of asArray(el["flowNodeRef"])) { const n = nodes[textOf(ref) ?? ""]; if (n) n.lane = id; }
      readLanes(el["childLaneSet"]); // a raia de dentro vale mais
    }
  };
  for (const set of asArray(proc["laneSet"])) readLanes(set);

  for (const el of asArray(proc["sequenceFlow"] as XmlNode | XmlNode[])) {
    const f: SequenceFlow = {
      id: String(el["@id"] ?? ""),
      source: String(el["@sourceRef"] ?? ""),
      target: String(el["@targetRef"] ?? ""),
      condition: textOf(el["conditionExpression"]),
    };
    if (!f.id || !nodes[f.source] || !nodes[f.target]) { problems.push({ code: "invalid_flow", nodeId: f.id || undefined }); continue; }
    if (f.condition) { try { evaluate(f.condition, {}); } catch (e) { problems.push({ code: "invalid_condition", nodeId: f.id, detail: (e as Error).message }); } }
    flows[f.id] = f;
    nodes[f.source]!.outgoing.push(f.id);
    nodes[f.target]!.incoming.push(f.id);
  }

  const starts = Object.values(nodes).filter((n) => n.type === "startEvent");
  if (starts.length !== 1) problems.push({ code: "one_start_required", detail: String(starts.length) });
  if (!Object.values(nodes).some((n) => n.type === "endEvent")) problems.push({ code: "end_required" });
  for (const n of Object.values(nodes)) {
    if (n.type !== "endEvent" && n.outgoing.length === 0) problems.push({ code: "no_outgoing", nodeId: n.id });
    if (n.type !== "startEvent" && n.incoming.length === 0) problems.push({ code: "no_incoming", nodeId: n.id });
    if (n.type === "exclusiveGateway" && n.defaultFlow && !n.outgoing.includes(n.defaultFlow)) problems.push({ code: "invalid_default", nodeId: n.id });
  }
  // Gateway exclusivo com mais de uma saída precisa de saída padrão: sem ela, a execução quebra quando nada bate.
  for (const n of Object.values(nodes)) {
    if (n.type !== "exclusiveGateway" || n.outgoing.length < 2) continue;
    if (!n.defaultFlow) problems.push({ code: "default_required", nodeId: n.id });
    for (const fid of n.outgoing) if (fid !== n.defaultFlow && !flows[fid]!.condition) problems.push({ code: "condition_required", nodeId: fid });
  }
  if (problems.length) throw new BpmnValidationError(problems);

  return { id: String(proc["@id"]), name: proc["@name"] as string | undefined, nodes, flows, startId: starts[0]!.id, lanes };
}
