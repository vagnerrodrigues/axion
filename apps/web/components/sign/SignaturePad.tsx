"use client";

import { useRef, type PointerEvent } from "react";

/** Assinatura desenhada com dedo ou mouse; devolve um PNG em data URL (null quando limpa). */
export function SignaturePad({ label, clearLabel, onChange }: { label: string; clearLabel: string; onChange: (png: string | null) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);

  const point = (e: PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * e.currentTarget.width, ((e.clientY - r.top) / r.height) * e.currentTarget.height] as const;
  };
  const down = (e: PointerEvent<HTMLCanvasElement>) => {
    drawing.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    const c = e.currentTarget.getContext("2d")!;
    c.lineWidth = 3; c.lineCap = "round"; c.lineJoin = "round"; c.strokeStyle = "#101828";
    c.beginPath(); c.moveTo(...point(e));
  };
  const move = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return;
    const c = e.currentTarget.getContext("2d")!;
    c.lineTo(...point(e)); c.stroke();
  };
  const up = () => {
    if (!drawing.current) return;
    drawing.current = false;
    onChange(canvas.current!.toDataURL("image/png"));
  };
  const clear = () => {
    const c = canvas.current!;
    c.getContext("2d")!.clearRect(0, 0, c.width, c.height);
    onChange(null);
  };

  return (
    <div>
      <canvas ref={canvas} width={600} height={180} role="img" aria-label={label} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
        className="w-full touch-none rounded-ax border border-ax-border bg-white" />
      <button type="button" className="mt-1 text-xs text-ax-muted underline" onClick={clear}>{clearLabel}</button>
    </div>
  );
}
