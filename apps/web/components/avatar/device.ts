import { useSyncExternalStore } from "react";
import { quality, type Quality } from "@/lib/livia/state";

const RM = "(prefers-reduced-motion: reduce)";
const watchMotion = (l: () => void) => { const q = matchMedia(RM); q.addEventListener("change", l); return () => q.removeEventListener("change", l); };
export const useReducedMotion = () => useSyncExternalStore(watchMotion, () => matchMedia(RM).matches, () => false);

/** `null` quando o navegador não abre WebGL 2 (quem chama vê o desenho vetorial). */
export function probe(): Quality | null {
  const gl = document.createElement("canvas").getContext("webgl2");
  if (!gl) return null;
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const renderer = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  const nav = navigator as Navigator & { deviceMemory?: number };
  return quality({ cores: nav.hardwareConcurrency, memory: nav.deviceMemory, touch: matchMedia("(pointer: coarse)").matches, width: innerWidth, renderer });
}
