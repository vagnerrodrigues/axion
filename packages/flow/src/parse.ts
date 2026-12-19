import { XMLParser } from "fast-xml-parser";
import { evaluate } from "./expression.js";
import { parseDuration } from "./duration.js";
import type { FlowNode, NodeType, ProcessModel, SequenceFlow } from "./model.js";

export class BpmnValidationError extends Error {
  constructor(public readonly problems: string[]) {
    super(`BPMN inválido:\n- ${problems.join("\n- ")}`);
  }
}

const SUPPORTED: Record<string, NodeType | "intermediateCatchEvent"> = {
  startEvent: "startEvent",
  endEvent: "endEvent",
  userTask: "userTask",
  serviceTask: "serviceTask",
  exclusiveGateway: "exclusiveGateway",
  parallelGateway: "parallelGateway",
  intermediateCatchEvent: "intermediateCatchEvent",
};
const IGNORED = new Set(["sequenceFlow", "documentation", "extensionElements", "laneSet", "incoming", "outgoing"]);

const stripNs = (name: string) => name.replace(/^[^:]+:/, "");
const asArray = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

type XmlNode = Record<string, unknown>;

function textOf(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v === "string") return v.trim();
  if (typeof v === "object" && "#text" in (v as XmlNode)) return String((v as XmlNode)["#text"]).trim();
  return undefined;
}

/** Converte XML BPMN 2.0 em modelo executável e valida o subconjunto suportado. */
export function parseBpmn(xml: string, processId?: string): ProcessModel {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@",
    removeNSPrefix: true,
    processEntities: false,
    allowBooleanAttributes: true,
  });
  const doc = parser.parse(xml) as XmlNode;
  const definitions = doc["definitions"] as XmlNode | undefined;
  if (!definitions) throw new BpmnValidationError(["elemento <definitions> não encontrado"]);
  const processes = asArray(definitions["process"] as XmlNode | XmlNode[]);
  const proc = processId ? processes.find((p) => p["@id"] === processId) : processes[0];
  if (!proc) throw new BpmnValidationError(["nenhum <process> encontrado"]);

  const problems: string[] = [];
  const nodes: Record<string, FlowNode> = {};
  const flows: Record<string, SequenceFlow> = {};

  for (const [rawKey, value] of Object.entries(proc)) {
    if (rawKey.startsWith("@") || rawKey === "#text") continue;
    const key = stripNs(rawKey);
    if (IGNORED.has(key)) continue;
    const kind = SUPPORTED[key];
    if (!kind) { problems.push(`elemento não suportado: <${key}>`); continue; }
    for (const el of asArray(value as XmlNode | XmlNode[])) {
      const id = String(el["@id"] ?? "");
      if (!id) { problems.push(`<${key}> sem id`); continue; }
      let type: NodeType;
      const node: Partial<FlowNode> = { id, name: el["@name"] as string | undefined, incoming: [], outgoing: [] };
      if (kind === "intermediateCatchEvent") {
        const timer = el["timerEventDefinition"] as XmlNode | undefined;
        const message = el["messageEventDefinition"] as XmlNode | undefined;
        if (timer) {
          type = "timerEvent";
          node.timerDuration = textOf(timer["timeDuration"]);
          if (!node.timerDuration) problems.push(`${id}: timer sem timeDuration`);
          else { try { parseDuration(node.timerDuration); } catch { problems.push(`${id}: duração inválida ${node.timerDuration}`); } }
        } else if (message) {
          type = "messageEvent";
          node.messageName = (message["@messageRef"] as string | undefined) ?? (el["@name"] as string | undefined);
          if (!node.messageName) problems.push(`${id}: mensagem sem messageRef`);
        } else {
          problems.push(`${id}: evento intermediário só suporta timer ou mensagem`);
          continue;
        }
      } else {
        type = kind;
      }
      if (type === "serviceTask") node.taskType = (el["@taskType"] as string | undefined) ?? "noop";
      if (type === "userTask") node.assignee = el["@assignee"] as string | undefined;
      if (type === "exclusiveGateway") node.defaultFlow = el["@default"] as string | undefined;
      if (nodes[id]) problems.push(`id duplicado: ${id}`);
      nodes[id] = { ...(node as FlowNode), type };
    }
  }

  for (const el of asArray(proc["sequenceFlow"] as XmlNode | XmlNode[])) {
    const f: SequenceFlow = {
      id: String(el["@id"] ?? ""),
      source: String(el["@sourceRef"] ?? ""),
      target: String(el["@targetRef"] ?? ""),
      condition: textOf(el["conditionExpression"]),
    };
    if (!f.id || !nodes[f.source] || !nodes[f.target]) { problems.push(`fluxo inválido: ${f.id || "(sem id)"}`); continue; }
    if (f.condition) { try { evaluate(f.condition, {}); } catch (e) { problems.push(`${f.id}: condição inválida (${(e as Error).message})`); } }
    flows[f.id] = f;
    nodes[f.source]!.outgoing.push(f.id);
    nodes[f.target]!.incoming.push(f.id);
  }

  const starts = Object.values(nodes).filter((n) => n.type === "startEvent");
  if (starts.length !== 1) problems.push(`o processo precisa de exatamente 1 startEvent (tem ${starts.length})`);
  if (!Object.values(nodes).some((n) => n.type === "endEvent")) problems.push("o processo precisa de ao menos 1 endEvent");
  for (const n of Object.values(nodes)) {
    if (n.type !== "endEvent" && n.outgoing.length === 0) problems.push(`${n.id}: nó sem saída`);
    if (n.type !== "startEvent" && n.incoming.length === 0) problems.push(`${n.id}: nó inalcançável (sem entrada)`);
    if (n.type === "exclusiveGateway" && n.defaultFlow && !n.outgoing.includes(n.defaultFlow)) problems.push(`${n.id}: default aponta para fluxo que não sai dele`);
  }
  if (problems.length) throw new BpmnValidationError(problems);

  return { id: String(proc["@id"]), name: proc["@name"] as string | undefined, nodes, flows, startId: starts[0]!.id };
}
