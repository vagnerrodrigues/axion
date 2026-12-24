"use client";

import "bpmn-js/dist/assets/diagram-js.css";
import "bpmn-js/dist/assets/bpmn-js.css";
import "bpmn-js/dist/assets/bpmn-font/css/bpmn-embedded.css";
import "./flow-canvas.css";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { fit, moddleExtensions, svc, theme } from "./editor/modeler";

export type Marks = Record<string, "done" | "wait" | "fail">;

/** Desenho só para leitura; `marks` colore por onde a execução passou. */
export function FlowDiagram({ xml, marks, label }: { xml: string; marks?: Marks; label: string }) {
  const t = useTranslations("flow.editor");
  const box = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const key = JSON.stringify(marks ?? {});
  useEffect(() => {
    let alive = true;
    let viewer: { destroy(): void } | null = null;
    (async () => {
      const { default: Viewer } = await import("bpmn-js/lib/NavigatedViewer");
      if (!alive || !box.current) return;
      const v = new Viewer({ container: box.current, ...theme(), moddleExtensions } as ConstructorParameters<typeof Viewer>[0]);
      viewer = v;
      await v.importXML(xml);
      if (!alive) return;
      const canvas = svc(v as never, "canvas");
      const registry = svc(v as never, "elementRegistry");
      fit(v as never);
      for (const [id, m] of Object.entries(JSON.parse(key) as Marks)) if (registry.get(id)) canvas.addMarker(id, `ax-${m}`);
      setFailed(false);
    })().catch(() => alive && setFailed(true));
    return () => { alive = false; viewer?.destroy(); };
  }, [xml, key]);
  return failed ? <p className="p-6 text-sm text-ax-muted">{t("drawError")}</p>
    : <div ref={box} role="img" aria-label={label} className="ax-canvas h-72 w-full overflow-hidden rounded-ax-lg bg-ax-bg" />;
}
