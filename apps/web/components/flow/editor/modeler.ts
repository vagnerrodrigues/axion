import type Modeler from "bpmn-js/lib/Modeler";
import { clean, formOf, itemOf, readConfig, type Config, type ItemKey } from "@/lib/flow-editor";

/**
 * Ligação com o bpmn-js: só o que o motor do AXION executa. A barra lateral padrão sai (a nossa tem nome em
 * cada item e já cria a etapa configurada) e o menu de cada elemento oferece apenas os próximos passos válidos.
 */
export interface Bo { id: string; name?: string; $type: string; config?: string; trigger?: string; taskType?: string; timeout?: string;
  default?: Bo; conditionExpression?: { body?: string }; sourceRef?: Bo; targetRef?: Bo; outgoing?: Bo[]; incoming?: Bo[]; eventDefinitions?: EventDef[]; [k: string]: unknown }
export interface EventDef { $type: string; timeDuration?: { body?: string }; messageRef?: { id: string; name?: string } }
export interface El { id: string; type: string; businessObject: Bo; waypoints?: { x: number; y: number }[]; labels?: El[]; labelTarget?: El; x: number; y: number; width: number; height: number; parent?: El }
interface Definitions { rootElements: { $type: string; id: string; name?: string }[] }

interface Services {
  elementRegistry: { get(id: string): El | undefined; filter(fn: (e: El) => boolean): El[] };
  modeling: { updateProperties(e: El, p: Record<string, unknown>): void; updateModdleProperties(e: El, o: unknown, p: Record<string, unknown>): void; removeElements(e: El[]): void; createShape(s: El, at: { x: number; y: number; width?: number; height?: number }, parent: unknown): El; connect(a: El, b: El): El; moveShape(s: El, by: { x: number; y: number }): void; addLane(e: El, at: "top" | "bottom"): El };
  spaceTool: { calculateAdjustments(e: El[], axis: "x" | "y", delta: number, start: number): { movingShapes: El[]; resizingShapes: El[] }; makeSpace(m: El[], r: El[], d: { x: number; y: number }, dir: string, start: number): void };
  bpmnFactory: { create(type: string, attrs?: Record<string, unknown>): Bo };
  elementFactory: { createShape(a: Record<string, unknown>): El; createParticipantShape(a?: Record<string, unknown>): El };
  create: { start(e: Event, s: El, ctx?: { source?: El }): void };
  autoPlace: { append(source: El, s: El): El };
  connect: { start(e: Event, s: El): void };
  selection: { get(): El[]; select(e: El | El[] | null): void };
  canvas: { zoom(l: number | "fit-viewport", c?: "auto"): number; viewbox(): { x: number; y: number; width: number; height: number }; getRootElement(): unknown; addMarker(id: string, c: string): void; removeMarker(id: string, c: string): void; scrollToElement(e: El, pad?: number): void };
  commandStack: { registerHandler(name: string, h: unknown): void; execute(name: string, ctx: unknown): void; undo(): void; redo(): void; canUndo(): boolean; canRedo(): boolean };
  overlays: { add(id: string, o: { position: { top?: number; bottom?: number; left?: number; right?: number }; html: HTMLElement; scale?: { min: number } }): void };
  eventBus: { on(e: string | string[], fn: (ev: { element?: El }) => void): void };
}
export const svc = <K extends keyof Services>(m: Modeler, k: K) => m.get(k) as Services[K];
export type Labels = Record<ItemKey, string> & { yes: string; no: string; giveBack: string; fix: string; lane: string; above: string; below: string; append: string; connect: string; remove: string };
/** Cada tela de edição tem um modelador; ele lembra se o desenho é de processo. */
const processes = new WeakSet<Modeler>();

const AXION = {
  name: "AXION", prefix: "axion", uri: "https://axion.dev/bpmn", xml: { tagAlias: "lowerCase" }, associations: [],
  types: [
    { name: "Start", extends: ["bpmn:StartEvent"], properties: [{ name: "trigger", isAttr: true, type: "String" }, { name: "config", isAttr: true, type: "String" }] },
    { name: "Service", extends: ["bpmn:ServiceTask"], properties: [{ name: "taskType", isAttr: true, type: "String" }, { name: "config", isAttr: true, type: "String" }] },
    { name: "Person", extends: ["bpmn:UserTask"], properties: [{ name: "config", isAttr: true, type: "String" }] },
    { name: "Call", extends: ["bpmn:CallActivity"], properties: [{ name: "config", isAttr: true, type: "String" }] },
    { name: "Owner", extends: ["bpmn:Lane"], properties: [{ name: "config", isAttr: true, type: "String" }] },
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
  const process = processes.has(m);
  let config = it.config;
  if (key === "approval") config = { ...config, outcomes: process
    ? [{ key: "approved", label: labels.yes }, { key: "returned", label: labels.giveBack, optionalForm: true, commentRequired: true }, { key: "rejected", label: labels.no, optionalForm: true, commentRequired: true }]
    : [{ key: "approved", label: labels.yes }, { key: "rejected", label: labels.no }] };
  // Com raias no desenho, a etapa nova é de quem responde pela raia onde for solta.
  if (process && it.type === "bpmn:UserTask" && lanesOf(m).length) config = { ...config, assignee: "lane" };
  const businessObject = f.create(it.type, { name: labels[key], ...(it.taskType && { taskType: it.taskType }), ...(it.trigger && { trigger: it.trigger }), ...(config && { config: JSON.stringify(config) }) });
  const task = it.type.endsWith("Task") || it.type === "bpmn:CallActivity";
  const shape = svc(m, "elementFactory").createShape({ type: it.type, businessObject, ...(it.def && { eventDefinitionType: it.def }), ...(task && { width: 130, height: 80 }) });
  const def = shape.businessObject.eventDefinitions?.[0];
  if (def && it.duration) def.timeDuration = f.create("bpmn:FormalExpression", { body: it.duration }) as { body?: string };
  if (def && it.message) def.messageRef = messageRef(m, it.message);
  return shape;
}

const isFlow = (e: El) => e.type === "bpmn:SequenceFlow";
const canLeave = (e: El) => e.type !== "bpmn:EndEvent" && !isFlow(e) && e.type.startsWith("bpmn:") && !["bpmn:Process", "bpmn:Collaboration", "bpmn:Participant", "bpmn:Lane"].includes(e.type);
const byType = (m: Modeler, type: string) => svc(m, "elementRegistry").filter((e) => e.type === type && !e.labelTarget);
export const lanesOf = (m: Modeler) => byType(m, "bpmn:Lane");
/** Raia mais interna em que o item está. */
export const laneOf = (m: Modeler, bo: Bo) => lanesOf(m).filter((l) => (l.businessObject.flowNodeRef as Bo[] | undefined)?.includes(bo)).sort((a, b) => a.width * a.height - b.width * b.height)[0];

/** Clique na barra lateral: segue depois da etapa selecionada; sem seleção, entra no meio da área visível. */
export function addItem(m: Modeler, key: ItemKey, labels: Labels) {
  const shape = makeShape(m, key, labels);
  const [from] = svc(m, "selection").get();
  let added: El;
  if (from && !from.labelTarget && canLeave(from) && key !== "start") added = svc(m, "autoPlace").append(from, shape);
  else {
    const v = svc(m, "canvas").viewbox();
    // Com raias, o item precisa cair dentro delas: na raia selecionada ou no ponto mais perto do meio da tela.
    const pool = byType(m, "bpmn:Participant")[0];
    const area = from?.type === "bpmn:Lane" ? from : pool;
    const inside = (at: number, min: number, size: number, half: number) => Math.min(Math.max(at, min + half), min + size - half);
    const x = v.x + v.width / 2, y = area === from ? area!.y + area!.height / 2 : v.y + v.height / 2;
    added = svc(m, "modeling").createShape(shape, area ? { x: Math.round(inside(x, area.x + 40, area.width - 40, 75)), y: Math.round(inside(y, area.y, area.height, 50)) } : { x: Math.round(x), y: Math.round(y) }, pool ?? svc(m, "canvas").getRootElement());
  }
  svc(m, "selection").select(added);
}

/** Vários comandos como um só: um desfazer volta tudo. */
const batch = (m: Modeler, run: () => void) => svc(m, "commandStack").execute("axion.batch", { run });

/** Nova raia. A primeira envolve o que já está desenhado e abre outra, vazia, embaixo. */
export function addLane(m: Modeler, labels: Labels, name: string) {
  const [picked] = svc(m, "selection").get();
  const modeling = svc(m, "modeling");
  let lane: El | undefined;
  batch(m, () => {
    let pool = byType(m, "bpmn:Participant")[0];
    if (!pool) {
      const all = svc(m, "elementRegistry").filter((e) => !!e.parent && !e.waypoints);
      const [x0, y0, x1, y1] = all.length ? [Math.min(...all.map((e) => e.x)), Math.min(...all.map((e) => e.y)), Math.max(...all.map((e) => e.x + e.width)), Math.max(...all.map((e) => e.y + e.height))] : [160, 80, 760, 200];
      const shape = svc(m, "elementFactory").createParticipantShape({ isHorizontal: true });
      Object.assign(shape, { width: Math.max(600, x1 - x0 + 160), height: Math.max(160, y1 - y0 + 60) });
      pool = modeling.createShape(shape, { x: x0 - 100 + shape.width / 2, y: (y0 + y1) / 2 }, svc(m, "canvas").getRootElement());
      modeling.updateProperties(pool, { name });
    }
    const before = lanesOf(m);
    const last = before.filter((l) => l.parent === pool).sort((a, b) => b.y - a.y)[0];
    lane = modeling.addLane(picked?.type === "bpmn:Lane" && before.includes(picked) ? picked : last ?? pool, "bottom");
    let n = before.length;
    for (const l of lanesOf(m).filter((x) => !before.includes(x)).sort((a, b) => a.y - b.y)) modeling.updateProperties(l, { name: `${labels.lane} ${++n}` });
  });
  svc(m, "selection").select(lane!);
}

interface Answer { key: string; label: string }
/** Pode criar os caminhos: tem opções e o que vem depois ainda não é uma decisão. */
export const needsPaths = (el: El) => {
  const out = el.businessObject.outgoing ?? [];
  return ((configOf(el).outcomes as Answer[] | undefined)?.length ?? 0) > 1 && out.length < 2 && out[0]?.targetRef?.$type !== "bpmn:ExclusiveGateway";
};
/** Depois da etapa, uma decisão com um caminho por opção: a primeira segue o que já estava ligado, devolver volta para quem pediu e as outras encerram. */
export function createPaths(m: Modeler, el: El, labels: Labels) {
  const modeling = svc(m, "modeling");
  const registry = svc(m, "elementRegistry");
  const answers = configOf(el).outcomes as Answer[];
  batch(m, () => {
    const old = el.businessObject.outgoing?.[0];
    const next = old?.targetRef && registry.get(old.targetRef.id);
    if (old) modeling.removeElements([registry.get(old.id)!]);
    const all = () => registry.filter((e) => !!e.parent);
    const makeRoom = (axis: "x" | "y", delta: number, from: number) => {
      const { movingShapes, resizingShapes } = svc(m, "spaceTool").calculateAdjustments(all(), axis, delta, from);
      svc(m, "spaceTool").makeSpace(movingShapes, resizingShapes, { x: 0, y: 0, [axis]: delta }, axis === "x" ? "e" : "s", from);
    };
    const [midX, midY, right, bottom] = [el.x + el.width / 2, el.y + el.height / 2, el.x + el.width, el.y + el.height];
    makeRoom("x", 220, right + 5);
    // A devolução fica embaixo da etapa e as recusas embaixo e à direita: abre só a altura que faltar.
    const goesBack = (a: Answer, i: number) => i > 0 && a.key === "returned" && processes.has(m);
    const ends = answers.filter((a, i) => i > 0 && !goesBack(a, i)).length;
    const box = (e: El) => ["bpmn:Participant", "bpmn:Lane"].includes(e.type);
    const limit = Math.min(...all().filter((e) => !e.waypoints).flatMap((e) => (box(e) ? (e.y <= el.y && e.y + e.height >= bottom && e.x <= el.x ? [e.y + e.height] : []) : e.y >= bottom && e.x < right + 240 && e.x + e.width > el.x - 20 ? [e.y] : [])));
    const missing = Math.max(1, ends) * 100 + 60 - (limit - bottom);
    if (missing > 0 && Number.isFinite(limit)) makeRoom("y", missing, bottom + 5);
    const gateway = modeling.createShape(makeShape(m, "xor", labels), { x: right + 85, y: midY }, el.parent);
    modeling.connect(el, gateway);
    let row = 0;
    answers.forEach((a, i) => {
      let to = i === 0 ? next : undefined;
      const back = goesBack(a, i);
      if (!to) {
        const shape = makeShape(m, back ? "task" : "end", labels);
        if (back) {
          const start = byType(m, "bpmn:StartEvent")[0];
          const form = start ? formOf(configOf(start)) : [];
          Object.assign(shape.businessObject, { name: labels.fix, config: JSON.stringify({ assignee: "starter", ...(form.length ? { form } : {}) }) });
        } else shape.businessObject.name = i ? a.label : labels.end;
        to = modeling.createShape(shape, back ? { x: midX, y: bottom + 100 } : { x: right + 200, y: i ? bottom + 100 * ++row : midY }, el.parent);
      }
      const flow = modeling.connect(gateway, to);
      if (back) modeling.connect(to, el);
      modeling.updateProperties(flow, { name: a.label });
      // Os caminhos descem juntos da decisão: o nome vai para o trecho final, onde já se separaram.
      const [from, end] = flow.waypoints?.slice(-2) ?? [];
      const label = flow.labels?.[0];
      if (i && from && end && label) modeling.moveShape(label, { x: Math.round((from.x + end.x) / 2 - label.x - label.width / 2), y: Math.round(end.y - 14 - label.y - label.height / 2) });
      if (i === answers.length - 1) setDefault(m, gateway, flow);
      else setCondition(m, flow, `\${steps.${el.id}.outcome == "${a.key}"}`);
    });
  });
  svc(m, "selection").select(el);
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
      if (el.type === "bpmn:Lane") {
        const add = (at: "top" | "bottom") => { const l = svc(m!, "modeling").addLane(el, at); setProps(m!, l, { name: `${labels.lane} ${lanesOf(m!).length}` }); svc(m!, "selection").select(l); };
        return { above: { group: "model", className: "bpmn-icon-lane-insert-above", title: labels.above, action: { click: () => add("top") } }, below: { group: "model", className: "bpmn-icon-lane-insert-below", title: labels.below, action: { click: () => add("bottom") } }, ...remove };
      }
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
  svc(m, "commandStack").registerHandler("axion.batch", class { preExecute(ctx: { run: () => void }) { ctx.run(); } });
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
