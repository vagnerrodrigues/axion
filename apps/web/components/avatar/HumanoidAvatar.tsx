"use client";

/** Tema "humanoide": a personagem 3D (lib/ai-assistant). Sem WebGL ou sem o modelo, fica o retrato. */
import { useEffect, useRef, useState } from "react";
import type { CharacterState } from "@/lib/ai-assistant/behavior";
import type { Assistant } from "@/lib/ai-assistant/engine";
import type { GlobeState } from "@/lib/livia/state";
import { useReducedMotion } from "./device";
import type { AvatarProps } from "./types";

const STATE: Record<GlobeState, CharacterState> = {
  idle: "idle", listening: "listening", processing: "thinking", speaking: "speaking", executing: "executing", alert: "alert",
};

export function HumanoidAvatar({ state = "idle", audio, mouth, label }: AvatarProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const assistant = useRef<Assistant | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "fallback">("loading");
  const still = useReducedMotion();
  const live = useRef({ state: STATE[state], audio, mouth, still });

  useEffect(() => {
    live.current = { state: STATE[state], audio, mouth, still };
    assistant.current?.update({ state: STATE[state], reducedMotion: still });
  }, [state, audio, mouth, still]);

  useEffect(() => {
    let alive = true;
    import("@/lib/ai-assistant/engine").then(async ({ createAssistant }) => {
      if (!alive || !canvas.current) return;
      const created = await createAssistant(canvas.current, {
        state: live.current.state, reducedMotion: live.current.still,
        level: () => live.current.mouth?.()?.level ?? live.current.audio?.()?.level ?? 0,
        viseme: () => live.current.mouth?.()?.viseme ?? null,
      });
      if (!alive) return created.dispose();
      assistant.current = created;
      created.update({ state: live.current.state, reducedMotion: live.current.still });
      setStatus("ready");
    }).catch(() => alive && setStatus("fallback"));
    return () => {
      alive = false;
      assistant.current?.dispose();
      assistant.current = null;
    };
  }, []);

  return (
    <div role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true} data-avatar="humanoid" data-livia={state}
      className="pointer-events-none relative size-full overflow-hidden bg-[#04060c]">
      {status === "fallback"
        // eslint-disable-next-line @next/next/no-img-element -- reserva sem WebGL
        ? <img src="/ai-assistant/reference.jpg" alt="" className="absolute inset-0 size-full object-cover object-top" />
        : <canvas ref={canvas} className={`absolute inset-0 size-full transition-opacity duration-500 ${status === "ready" ? "" : "opacity-0"}`} />}
    </div>
  );
}
