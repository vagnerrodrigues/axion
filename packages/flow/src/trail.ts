import type { ProcessModel } from "./model.js";

/** Caminho do caso no desenho: setas percorridas, setas que levam aonde ele está parado, etapas visitadas e a espera. */
export interface Trail { done: string[]; now: string[]; nodes: string[]; at: string[] }

/**
 * `entered` são as etapas em que o caso entrou, na ordem, com a seta usada (`via`). Casos anteriores ao registro da
 * seta não têm `via`: vale a seta que sai da etapa visitada por último entre as que levam até ali.
 */
export function trailOf(model: ProcessModel, entered: { nodeId: string | null; via?: string | null }[], waiting: string[]): Trail {
  const last = new Map<string, number>(); // etapa -> última visita
  const used = new Set<string>();
  const into = new Map<string, string>(); // etapa -> seta da última entrada
  entered.forEach(({ nodeId, via }, i) => {
    const node = nodeId ? model.nodes[nodeId] : undefined;
    if (!node) return;
    const flow = via && model.flows[via] ? via
      : node.incoming.filter((f) => last.has(model.flows[f]!.source)).sort((a, b) => last.get(model.flows[b]!.source)! - last.get(model.flows[a]!.source)!)[0];
    if (flow) { used.delete(flow); used.add(flow); into.set(node.id, flow); }
    last.set(node.id, i);
  });
  const at = [...new Set(waiting)].filter((n) => model.nodes[n]);
  const now = at.flatMap((n) => into.get(n) ?? []);
  return { done: [...used].filter((f) => !now.includes(f)), now, nodes: [...last.keys()], at };
}
