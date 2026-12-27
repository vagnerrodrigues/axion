"use client";

/**
 * Tema "Lívia": retrato de frente, animado em tempo real, sobre fundo e anel desenhados à parte.
 * Sem WebGL fica o mesmo retrato parado, no mesmo enquadramento.
 */
import { useEffect, useRef, useState } from "react";
import { animator, framing, IMAGE, RING, restPose } from "@/lib/livia-portrait/motion";
import { createPortrait, type Portrait } from "@/lib/livia-portrait/renderer";
import { useReducedMotion } from "./device";
import type { AvatarProps } from "./types";

const SRC = "/livia/portrait.webp";

export function LiviaPortrait({ state = "idle", audio, mouth, label, bottom = 0 }: AvatarProps) {
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [status, setStatus] = useState<"loading" | "ready" | "fallback">("loading");
  const still = useReducedMotion();
  const view = framing(size.width, size.height, bottom);
  const live = useRef({ state, audio, mouth, still, view, size });
  useEffect(() => { live.current = { state, audio, mouth, still, view, size }; });

  useEffect(() => {
    const el = stage.current!;
    const observer = new ResizeObserver(() => setSize({ width: el.clientWidth, height: el.clientHeight }));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let alive = true, frame = 0, portrait: Portrait | null = null;
    const step = animator();
    createPortrait(canvas.current!, SRC).then((created) => {
      if (!alive) return created.dispose();
      portrait = created;
      let before = performance.now(), voice = 0;
      const loop = (now: number) => {
        const dt = Math.min(0.1, (now - before) / 1000);
        before = now;
        const l = live.current;
        const spoken = l.mouth?.();
        const level = spoken?.level ?? l.audio?.()?.level ?? 0;
        const pose = step(dt, { state: l.state, level, viseme: spoken?.viseme ?? null, still: l.still });
        if (l.size.width && l.size.height) created.draw(l.still ? { ...pose, smile: restPose().smile } : pose, l.view, l.size.width, l.size.height, now / 1000);
        voice += (level - voice) * Math.min(1, dt * 12);
        stage.current?.style.setProperty("--level", voice.toFixed(3));
        frame = requestAnimationFrame(loop);
      };
      frame = requestAnimationFrame(loop);
      setStatus("ready");
    }).catch(() => alive && setStatus("fallback"));
    return () => {
      alive = false;
      cancelAnimationFrame(frame);
      portrait?.dispose();
    };
  }, []);

  const { scale, x, y } = view;
  const box = (RING.r + 40) * 2 * scale;
  return (
    <div ref={stage} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true} data-avatar="livia" data-livia={state}
      className="ax-livia pointer-events-none relative size-full overflow-hidden">
      {size.height > 0 && (
        <svg className="ax-livia-ring absolute overflow-visible" viewBox="-460 -460 920 920" width={box} height={box}
          style={{ left: x + RING.x * scale - box / 2, top: y + RING.y * scale - box / 2 }}>
          <circle className="halo" r={RING.r} />
          <circle className="base" r={RING.r} />
          <circle className="arc" r={RING.r} pathLength={100} />
          <circle className="inner" r={335} />
          <circle className="pulse" r={RING.r} />
          <circle className="scan" r={378} pathLength={100} />
        </svg>
      )}
      <canvas ref={canvas} className={`absolute inset-0 size-full transition-opacity duration-500 ${status === "ready" ? "" : "opacity-0"}`} />
      {status === "fallback" && (
        // eslint-disable-next-line @next/next/no-img-element -- reserva sem WebGL, no mesmo enquadramento
        <img src={SRC} alt="" className="absolute max-w-none" style={{ left: x, top: y, width: IMAGE.width * scale }} />
      )}
    </div>
  );
}
