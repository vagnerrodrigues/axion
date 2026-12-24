import type Modeler from "bpmn-js/lib/Modeler";
import { clean, itemOf, readConfig, type Config, type ItemKey } from "@/lib/flow-editor";

/**
 * Ligação com o bpmn-js: só o que o motor do AXION executa. A barra lateral padrão sai (a nossa tem nome em
 * cada item e já cria a etapa configurada) e o menu de cada elemento oferece apenas os próximos passos válidos.
 */
export interface Bo { id: string; name?: string; $type: string; config?: string; trigger?: string; taskType?: string; timeout?: string;
  default?: Bo; conditionExpression?: { body?: string }; sourceRef?: Bo; targetRef?: Bo; outgoing?: Bo[]; incoming?: Bo[]; eventDefinitions?: EventDef[]; [k: string]: unknown }
export interface EventDef { $type: string; timeDuration?: { body?: string }; messageRef?: { id: string; name?: string } }
export interface El { id: string; type: string; businessObject: Bo; waypoints?: unknown[]; labelTarget?: El; width: number; height: number }
interface Definitions { rootElements: { $type: string; id: string; name?: string }[] }

interface Services {
  elementRegistry: { get(id: string): El | undefined; filter(fn: (e: El) => boolean): El[] };
  modeling: { updateProperties(e: El, p: Record<string, unknown>): void; updateModdleProperties(e: El, o: unknown, p: Record<string, unknown>): void; removeElements(e: El[]): void; createShape(s: El, at: { x: number; y: number }, parent: unknown): El };
  bpmnFactory: { create(type: string, attrs?: Record<string, unknown>): Bo };
  elementFactory: { createShape(a: Record<string, unknown>): El };
  create: { start(e: Event, s: El, ctx?: { source?: El }): void };
  autoPlace: { append(source: El, s: El): El };
  connect: { start(e: Event, s: El): void };
  selection: { get(): El[]; select(e: El | El[] | null): void };
  canvas: { zoom(l: number | "fit-viewport", c?: "auto"): number; viewbox(): { x: number; y: number; width: number; height: number }; getRootElement(): unknown; addMarker(id: string, c: string): void; removeMarker(id: string, c: string): void; scrollToElement(e: El, pad?: number): void };
  commandStack: { undo(): void; redo(): void; canUndo(): boolean; canRedo(): boolean };
  eventBus: { on(e: string | string[], fn: (ev: { element?: El }) => void): void };
}
export const svc = <K extends keyof Services>(m: Modeler, k: K) => m.get(k) as Services[K];
export type Labels = Record<ItemKey, string> & { yes: string; no: string; append: string; connect: string; remove: string };
/** Cada tela de edição tem um modelador; ele lembra se o desenho é de processo. */
const processes = new WeakSet<Modeler>();

const AXION = {
  name: "AXION", prefix: "axion", uri: "https://axion.dev/bpmn", xml: { tagAlias: "lowerCase" }, associations: [],
  types: [
    { name: "Start", extends: ["bpmn:StartEvent"], properties: [{ name: "trigger", isAttr: true, type: "String" }, { name: "config", isAttr: true, type: "String" }] },
    { name: "Service", extends: ["bpmn:ServiceTask"], properties: [{ name: "taskType", isAttr: true, type: "String" }, { name: "config", isAttr: true, type: "String" }] },
    { name: "Person", extends: ["bpmn:UserTask"], properties: [{ name: "config", isAttr: true, type: "String" }] },
    { name: "Wait", extends: ["bpmn:IntermediateCatchEvent"], properties: [{ name: "timeout", isAttr: true, type: "String" }] },
  ],
};

/** Mensagem do BPMN com esse nome, criada no documento se ainda não houver. */
function messageRef(m: Modeler, name: string) {
  const defs = m.getDefinitions() as unknown as Definitions;
  const found = defs.rootElements.find((x) => x.$type === "bpmn:Message" && x.name === name);
  if (found) return found;
  const msg = svc(m, "bpmnFactory").create("bpmn:Message", { name }) as unknown as Definitions["rootElements"][number];
  defs.rootElements.push(msg);
  return msg;
}

export function makeShape(m: Modeler, key: ItemKey, labels: Labels): El {
  const it = itemOf(key, processes.has(m));
  const f = svc(m, "bpmnFactory");
  const config = key === "approval" ? { ...it.config, outcomes: [{ key: "approved", label: labels.yes }, { key: "rejected", label: labels.no }] } : it.config;
  const businessObject = f.create(it.type, { name: labels[key], ...(it.taskType && { taskType: it.taskType }), ...(it.trigger && { trigger: it.trigger }), ...(config && { config: JSON.stringify(config) }) });
  const task = it.type.endsWith("Task");
  const shape = svc(m, "elementFactory").createShape({ type: it.type, businessObject, ...(it.def && { eventDefinitionType: it.def }), ...(task && { width: 130, height: 80 }) });
  const def = shape.businessObject.eventDefinitions?.[0];
  if (def && it.duration) def.timeDuration = f.create("bpmn:FormalExpression", { body: it.duration }) as { body?: string };
  if (def && it.message) def.messageRef = messageRef(m, it.message);
  return shape;
}

const isFlow = (e: El) => e.type === "bpmn:SequenceFlow";
const canLeave = (e: El) => e.type !== "bpmn:EndEvent" && !isFlow(e) && e.type.startsWith("bpmn:") && !["bpmn:Process", "bpmn:Collaboration"].includes(e.type);

/** Clique na barra lateral: segue depois da etapa selecionada; sem seleção, entra no meio da área visível. */
export function addItem(m: Modeler, key: ItemKey, labels: Labels) {
  const shape = makeShape(m, key, labels);
  const [from] = svc(m, "selection").get();
  let added: El;
  if (from && !from.labelTarget && canLeave(from) && key !== "start") added = svc(m, "autoPlace").append(from, shape);
  else {
    const v = svc(m, "canvas").viewbox();
    added = svc(m, "modeling").createShape(shape, { x: Math.round(v.x + v.width / 2), y: Math.round(v.y + v.height / 2) }, svc(m, "canvas").getRootElement());
  }
  svc(m, "selection").select(added);
}

const NEXT: [ItemKey, string][] = [["notify", "bpmn-icon-service-task"], ["task", "bpmn-icon-user-task"], ["xor", "bpmn-icon-gateway-xor"], ["timer", "bpmn-icon-intermediate-event-catch-timer"], ["end", "bpmn-icon-end-event-none"]];

export async function createModeler(container: HTMLElement, labels: Labels, process: boolean): Promise<Modeler> {
  const { default: Ctor } = await import("bpmn-js/lib/Modeler");
  let m: Modeler | null = null;
  function NoPalette() { /* a barra lateral é da tela, não do bpmn-js */ }
  class Pad {
    static $inject = ["contextPad"];
    constructor(pad: { registerProvider(p: unknown): void }) { pad.registerProvider(this); }
    getContextPadEntries(el: El) {
      const remove = { delete: { group: "edit", className: "bpmn-icon-trash", title: labels.remove, action: { click: () => svc(m!, "modeling").removeElements([el]) } } };
      if (el.labelTarget) return {};
      if (!canLeave(el)) return remove;
      return {
        ...Object.fromEntries(NEXT.map(([k, className]) => {
          const drag = (e: Event) => svc(m!, "create").start(e, makeShape(m!, k, labels), { source: el });
          return [`next-${k}`, { group: "model", className, title: `${labels.append}: ${labels[k]}`, action: { click: () => svc(m!, "autoPlace").append(el, makeShape(m!, k, labels)), dragstart: drag } }];
        })),
        connect: { group: "connect", className: "bpmn-icon-connection-multi", title: labels.connect, action: { click: (e: Event) => svc(m!, "connect").start(e, el), dragstart: (e: Event) => svc(m!, "connect").start(e, el) } },
        ...remove,
      };
    }
    getMultiElementContextPadEntries(els: El[]) {
      return { delete: { group: "edit", className: "bpmn-icon-trash", title: labels.remove, action: { click: () => svc(m!, "modeling").removeElements([...els]) } } };
    }
  }
  m = new Ctor({
    container, ...theme(), moddleExtensions: { axion: AXION },
    additionalModules: [{ paletteProvider: ["type", NoPalette], contextPadProvider: ["type", Pad] }],
  } as ConstructorParameters<typeof Ctor>[0]);
  if (process) processes.add(m);
  return m;
}

/** Mostra o desenho inteiro com uma folga, para o nome do último item não ficar cortado na borda. */
export function fit(m: Modeler) {
  const canvas = svc(m, "canvas");
  canvas.zoom(canvas.zoom("fit-viewport", "auto") * 0.92);
}

/** Cores do bpmn-js a partir dos tokens: ele grava a cor no SVG, então precisa do valor e não da variável. */
export function theme() {
  const css = getComputedStyle(document.documentElement);
  const v = (n: string) => css.getPropertyValue(n).trim();
  const fontFamily = getComputedStyle(document.body).fontFamily;
  return {
    bpmnRenderer: { defaultFillColor: v("--ax-surface-2"), defaultStrokeColor: v("--ax-text-muted"), defaultLabelColor: v("--ax-text") },
    textRenderer: { defaultStyle: { fontFamily, fontSize: 12 }, externalStyle: { fontFamily, fontSize: 12 } },
  };
}
export const moddleExtensions = { axion: AXION };

// ---------- Leitura e escrita das propriedades ----------
export const configOf = (e: El) => readConfig(e.businessObject.config);
export function setConfig(m: Modeler, e: El, patch: Config, replace = false) {
  if (!svc(m, "elementRegistry").get(e.id)) return; // apagado com o campo ainda aberto
  const next = clean(replace ? patch : { ...configOf(e), ...patch });
  svc(m, "modeling").updateProperties(e, { config: JSON.stringify(next) });
}
export function setProps(m: Modeler, e: El, p: Record<string, unknown>) {
  if (svc(m, "elementRegistry").get(e.id)) svc(m, "modeling").updateProperties(e, p);
}
export function setDuration(m: Modeler, e: El, iso: string) {
  svc(m, "modeling").updateModdleProperties(e, e.businessObject.eventDefinitions![0], { timeDuration: svc(m, "bpmnFactory").create("bpmn:FormalExpression", { body: iso }) });
}
export function setMessage(m: Modeler, e: El, name: string) {
  svc(m, "modeling").updateModdleProperties(e, e.businessObject.eventDefinitions![0], { messageRef: messageRef(m, name) });
}
export function setCondition(m: Modeler, e: El, body: string | undefined) {
  setProps(m, e, { conditionExpression: body ? svc(m, "bpmnFactory").create("bpmn:FormalExpression", { body }) : undefined });
}
/** Caminho padrão: o que sobra quando nenhuma condição vale, então não leva condição própria. */
export function setDefault(m: Modeler, gateway: El, flow: El) {
  setCondition(m, flow, undefined);
  setProps(m, gateway, { default: flow.businessObject });
}
