"use client";

import { useEffect, useRef, useState } from "react";

/** Desenha as páginas em canvas: celular não mostra PDF dentro da página. */
export function PdfView({ data, label, errorText }: { data: ArrayBuffer; label: string; errorText: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    const el = host.current!;
    void (async () => {
      const pdfjs = await import("pdfjs-dist");
      pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
      const task = pdfjs.getDocument({ data: data.slice(0) });
      const pdf = await task.promise;
      el.replaceChildren();
      for (let n = 1; n <= pdf.numPages && alive; n++) {
        const page = await pdf.getPage(n);
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: ((el.clientWidth || 600) / base.width) * Math.min(devicePixelRatio || 1, 2) });
        const canvas = document.createElement("canvas");
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        canvas.className = "mb-2 w-full rounded-ax-sm bg-white";
        el.appendChild(canvas);
        await page.render({ canvas, viewport }).promise;
      }
      await task.destroy();
    })().catch(() => alive && setFailed(true));
    return () => { alive = false; };
  }, [data]);

  return (
    <>
      {failed && <p role="alert" className="text-sm text-ax-danger">{errorText}</p>}
      <div ref={host} role="document" aria-label={label} tabIndex={0} className="max-h-[70vh] overflow-y-auto" />
    </>
  );
}
