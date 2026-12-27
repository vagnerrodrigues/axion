"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import type { Quality } from "@/lib/livia/state";
import { probe, useReducedMotion } from "@/components/avatar/device";
import type { AvatarProps } from "@/components/avatar/types";
import type { Live } from "./GlobeScene";
import { GlobeMark } from "./GlobeMark";

const GlobeScene = dynamic(() => import("./GlobeScene"), { ssr: false });

/** Tema "globo": holográfico 3D, acompanha o estado real da assistente. */
export function LiviaGlobe({ state = "idle", audio, label, top = 0, bottom = 0 }: AvatarProps) {
  const still = useReducedMotion();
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
