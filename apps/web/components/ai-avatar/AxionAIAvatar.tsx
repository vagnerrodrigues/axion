"use client";

import { useEffect, useRef, useState } from "react";
import type { Avatar, AvatarOptions, AvatarState } from "@/lib/ai-avatar/engine";

export type { AvatarState };

export interface AxionAIAvatarProps extends Omit<AvatarOptions, "reducedMotion" | "assets"> {
  /** Lado em px (ou qualquer medida CSS). Sem ele, ocupa o contêiner. */
  size?: number | string;
  /** Texto para leitores de tela, já traduzido. Sem ele, o avatar é decorativo. */
  label?: string;
  className?: string;
}

const POSTER = "/ai-avatar/avatar.webp";

/**
 * Rosto da IA do AXION. O Three.js só é baixado no navegador; até lá, e onde não há WebGL, aparece a imagem estática.
 * Nunca captura cliques: a interface por baixo continua usável.
 */
export function AxionAIAvatar({ size, label, className, state = "idle", intensity = 1, speed = 1, quality = "auto", level }: AxionAIAvatarProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const avatar = useRef<Avatar | null>(null);
  const [ready, setReady] = useState(false);
  const levelRef = useRef(level);
  const props = useRef<AvatarOptions>({});

  useEffect(() => {
    levelRef.current = level;
    props.current = { state, intensity, speed };
    avatar.current?.update(props.current);
  }, [state, intensity, speed, level]);

  useEffect(() => {
    let alive = true;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const onMotion = () => avatar.current?.update({ reducedMotion: motion.matches });
    motion.addEventListener("change", onMotion);
    import("@/lib/ai-avatar/engine").then(async ({ createAvatar }) => {
      if (!alive || !canvas.current) return;
      const created = await createAvatar(canvas.current, {
        ...props.current, quality, reducedMotion: motion.matches,
        level: levelRef.current ? () => levelRef.current?.() ?? 0 : undefined,
      });
      if (!alive) return created.dispose();
      avatar.current = created;
      created.update(props.current); // o estado pode ter mudado enquanto as imagens carregavam
      setReady(true);
    }).catch(() => setReady(false)); // sem WebGL: fica a imagem
    return () => {
      alive = false;
      motion.removeEventListener("change", onMotion);
      avatar.current?.dispose();
      avatar.current = null;
      setReady(false);
    };
  }, [quality]);

  return (
    <div role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}
      className={`pointer-events-none relative ${size === undefined ? "size-full" : ""} ${className ?? ""}`} style={size === undefined ? undefined : { width: size, height: size }}>
      {!ready && <span className="absolute inset-0 bg-cover bg-center bg-no-repeat" style={{ backgroundImage: `url(${POSTER})` }} />}
      <canvas ref={canvas} className={`absolute inset-0 size-full ${ready ? "" : "opacity-0"}`} />
    </div>
  );
}
