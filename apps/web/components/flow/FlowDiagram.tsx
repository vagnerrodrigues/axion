"use client";

import "bpmn-js/dist/assets/diagram-js.css";
import "bpmn-js/dist/assets/bpmn-js.css";
import "bpmn-js/dist/assets/bpmn-font/css/bpmn-embedded.css";
import "./flow-canvas.css";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { fit, moddleExtensions, svc, theme } from "./editor/modeler";

export type Marks = Record<string, "done" | "wait" | "fail" | "hot">;
/** Número no canto da etapa e texto embaixo dela. */
export type Notes = Record<string, { count?: number; late?: boolean; text?: string }>;

/** Desenho só para leitura; `marks` colore por onde a execução passou. */
export function FlowDiagram({ xml, marks, notes, label, tall }: { xml: string; marks?: Marks; notes?: Notes; label: string; tall?: boolean }) {
  const t = useTranslations("flow.editor");
  const box = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const key = JSON.stringify(marks ?? {});
  const noteKey = JSON.stringify(notes ?? {});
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
      const overlays = svc(v as never, "overlays");
      const tag = (cls: string, text: string) => Object.assign(document.createElement("span"), { className: cls, textContent: text });
      for (const [id, n] of Object.entries(JSON.parse(noteKey) as Notes)) {
        const el = registry.get(id);
        if (!el) continue;
        if (n.count) overlays.add(id, { position: { top: -14, right: 14 }, scale: { min: 0.9 }, html: tag(`ax-count${n.late ? " ax-late" : ""}`, String(n.count)) });
        if (n.text) overlays.add(id, { position: { bottom: -4, left: 0 }, scale: { min: 0.8 }, html: tag("ax-time", n.text) });
      }
      setFailed(false);
    })().catch(() => alive && setFailed(true));
    return () => { alive = false; viewer?.destroy(); };
  }, [xml, key, noteKey]);
  return failed ? <p className="p-6 text-sm text-ax-muted">{t("drawError")}</p>
    : <div ref={box} role="img" aria-label={label} className={`ax-canvas ${tall ? "h-96" : "h-72"} w-full overflow-hidden rounded-ax-lg bg-ax-bg`} />;
}
