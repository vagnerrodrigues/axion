"use client";

import { useEffect, useRef, useState } from "react";

/** Largura real do contêiner, para o SVG desenhar em pixels (texto não escala com o gráfico). */
export function useWidth<T extends HTMLElement>(initial = 600) {
  const ref = useRef<T>(null);
  const [w, setW] = useState(initial);
  // O contêiner precisa ter largura própria (w-full min-w-0): o SVG segue a largura dele, nunca o contrário.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, Math.round(e!.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}
