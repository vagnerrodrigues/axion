"use client";

import { useEffect, useRef, useState } from "react";
import { AxionAIAvatar, type AvatarState } from "@/components/ai-avatar/AxionAIAvatar";
import type { CharacterState } from "@/lib/ai-assistant/behavior";
import type { Assistant } from "@/lib/ai-assistant/engine";
import type { Viseme } from "@/lib/ai-assistant/visemes";

const STATE: Record<AvatarState, CharacterState> = {
  idle: "idle", listening: "listening", thinking: "thinking", processing: "thinking", responding: "speaking", success: "idle", error: "alert",
};

/**
 * A personagem 3D do AXION. Recebe só o estado da conversa, o volume e o formato da boca: não conhece o motor de IA.
 * Sem WebGL ou sem o modelo, mostra o avatar anterior.
 */
export function AxionAssistant({ state = "idle", level, viseme, label }: { state?: AvatarState; level?: () => number; viseme?: () => Viseme | null; label?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const assistant = useRef<Assistant | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "fallback">("loading");
  const levelRef = useRef(level);
  const visemeRef = useRef(viseme);
  const stateRef = useRef<CharacterState>(STATE[state]);

  useEffect(() => {
    levelRef.current = level;
    visemeRef.current = viseme;
    stateRef.current = STATE[state];
    assistant.current?.update({ state: stateRef.current });
  }, [state, level, viseme]);

  useEffect(() => {
    let alive = true;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const onMotion = () => assistant.current?.update({ reducedMotion: motion.matches });
    motion.addEventListener("change", onMotion);
    import("@/lib/ai-assistant/engine").then(async ({ createAssistant }) => {
      if (!alive || !canvas.current) return;
      const created = await createAssistant(canvas.current, { state: stateRef.current, reducedMotion: motion.matches, level: () => levelRef.current?.() ?? 0, viseme: () => visemeRef.current?.() ?? null });
      if (!alive) return created.dispose();
      assistant.current = created;
      created.update({ state: stateRef.current });
      setStatus("ready");
    }).catch(() => alive && setStatus("fallback"));
    return () => {
      alive = false;
      motion.removeEventListener("change", onMotion);
      assistant.current?.dispose();
      assistant.current = null;
    };
  }, []);

  if (status === "fallback") return <AxionAIAvatar state={state} level={level} label={label} />;
  return (
    <div role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true} className="pointer-events-none relative size-full bg-[#04060c]">
      <canvas ref={canvas} className={`absolute inset-0 size-full transition-opacity duration-500 ${status === "ready" ? "" : "opacity-0"}`} />
    </div>
  );
}
