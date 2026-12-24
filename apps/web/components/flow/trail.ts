import type Modeler from "bpmn-js/lib/Modeler";
import type { Trail } from "@/lib/flow";
import { svc, type El } from "./editor/modeler";

const NS = "http://www.w3.org/2000/svg";
const make = (tag: string, attrs: Record<string, string>) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };

/**
 * Caminho do caso: ao abrir, a linha laranja corre do início até onde ele parou. O percorrido fica contínuo; a seta que
 * leva à etapa em espera fica tracejada, com um ponto andando. Sem animação para quem pede menos movimento.
 */
export function drawTrail(v: Modeler, trail: Trail, shown: Set<string>) {
  const registry = svc(v, "elementRegistry") as unknown as { get(id: string): (El & { di: { set(k: string, x: string): void } }) | undefined; getGraphics(id: string): SVGGElement };
  const redraw = v.get("graphicsFactory") as { update(type: string, e: unknown, g: SVGGElement): void };
  const color = getComputedStyle(document.documentElement).getPropertyValue("--ax-accent").trim();
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const now = new Set(trail.now);
  const flows = [...trail.done, ...trail.now].filter((id) => registry.get(id)?.waypoints);
  let alive = true;
  /** Pinta a seta inteira, com a ponta. A da espera ganha o tracejado e o ponto. */
  const settle = (id: string) => {
    const el = registry.get(id)!, g = registry.getGraphics(id);
    el.di.set("bioc:stroke", color);
    redraw.update("connection", el, g);
    svc(v, "canvas").addMarker(id, now.has(id) ? "ax-now" : "ax-path");
    // Setas que chegam juntas dividem o último trecho: a percorrida fica por cima.
    const layer = g.closest(".djs-group");
    layer?.parentNode?.append(layer);
    const line = g.querySelector<SVGPathElement>(".djs-visual > path");
    if (now.has(id) && line && !still) {
      const dot = make("circle", { r: "7", class: "ax-dot" });
      dot.append(make("animateMotion", { dur: `${Math.min(3.2, Math.max(1.2, line.getTotalLength() / 110)).toFixed(2)}s`, repeatCount: "indefinite", path: line.getAttribute("d")! }));
      line.parentNode!.append(dot);
    }
    shown.add(id);
  };
  const fresh = flows.filter((id) => !shown.has(id));
  for (const id of flows) if (still || shown.has(id)) settle(id);
  const step = Math.min(420, 2600 / Math.max(1, fresh.length));
  (async () => {
    if (still) return;
    for (const id of fresh) {
      const line = registry.getGraphics(id).querySelector<SVGPathElement>(".djs-visual > path");
      if (!line) continue;
      const size = String(line.getTotalLength());
      const run = make("path", { d: line.getAttribute("d")!, class: "ax-run", "stroke-dasharray": size });
      line.parentNode!.append(run);
      // Aba em segundo plano pausa animações: o fim também vale se ela for cancelada.
      await run.animate([{ strokeDashoffset: size }, { strokeDashoffset: "0" }], { duration: step, easing: "linear", fill: "forwards" }).finished.catch(() => {});
      if (!alive) return;
      run.remove();
      settle(id);
    }
  })().catch(() => {});
  return () => { alive = false; };
}
