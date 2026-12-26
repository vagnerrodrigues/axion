"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { quality, type AudioFrame, type GlobeState, type Quality } from "@/lib/livia/state";
import type { Live } from "./GlobeScene";
import { GlobeMark } from "./GlobeMark";

const GlobeScene = dynamic(() => import("./GlobeScene"), { ssr: false });

const RM = "(prefers-reduced-motion: reduce)";
const watchMotion = (l: () => void) => { const q = matchMedia(RM); q.addEventListener("change", l); return () => q.removeEventListener("change", l); };

/** `null` quando o navegador não abre WebGL 2 (quem chama vê o desenho vetorial). */
function probe(): Quality | null {
  const gl = document.createElement("canvas").getContext("webgl2");
  if (!gl) return null;
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const renderer = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  const nav = navigator as Navigator & { deviceMemory?: number };
  return quality({ cores: nav.hardwareConcurrency, memory: nav.deviceMemory, touch: matchMedia("(pointer: coarse)").matches, width: innerWidth, renderer });
}

export interface LiviaGlobeProps {
  state?: GlobeState;
  /** Áudio real do momento (microfone ou voz), lido a cada quadro. `null` = sem fluxo de áudio. */
  audio?: () => AudioFrame | null;
  label?: string;
  /** Faixas do palco cobertas por controles, em pixels: o globo se enquadra no que sobra. */
  top?: number;
  bottom?: number;
}

/** A Lívia: um globo holográfico 3D que acompanha o estado real da assistente. Recebe só estado e áudio. */
export function LiviaGlobe({ state = "idle", audio, label, top = 0, bottom = 0 }: LiviaGlobeProps) {
  const still = useSyncExternalStore(watchMotion, () => matchMedia(RM).matches, () => false);
  const [tier, setTier] = useState<Quality | null | undefined>(undefined);
  useEffect(() => { const id = requestAnimationFrame(() => setTier(probe())); return () => cancelAnimationFrame(id); }, []);
  const live = useRef<Live>({ state, audio: () => null, still, top, bottom });
  useEffect(() => { live.current = { state, audio: audio ?? (() => null), still, top, bottom }; }, [state, audio, still, top, bottom]);

  return (
    <div role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true} data-livia={state}
      className="pointer-events-none relative size-full overflow-hidden bg-[#020714]">
      {tier === null && <div className="absolute inset-0 grid place-items-center"><GlobeMark className="size-2/3 max-h-64 max-w-64 rounded-full" /></div>}
      {/* sem movimento, cada mudança de estado pede um quadro novo */}
      {tier && <GlobeScene live={live} initial={tier} version={still ? `${state}-${top}-${bottom}` : ""} />}
    </div>
  );
}
