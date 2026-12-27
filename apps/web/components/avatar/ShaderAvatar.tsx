"use client";

/**
 * Temas desenhados por um único shader (aurora e pulso): um triângulo cobrindo o palco, sem three.js.
 * Os mesmos cuidados do globo: estados com transição, áudio real suavizado, teto de quadros, pausa quando
 * não está visível, resolução menor em aparelho modesto e um quadro parado com movimento reduzido.
 */
import { useEffect, useRef, useState } from "react";
import { approach, follow, LOOKS, type GlobeState } from "@/lib/livia/state";
import { ThemeMark } from "./AvatarMark";
import { probe, useReducedMotion } from "./device";
import { AURORA_FRAG, PULSE_FRAG, VERT } from "./shaders";
import type { AvatarProps } from "./types";

const UNIFORMS = ["uCenter", "uRadius", "uTime", "uFlow", "uPhase", "uLevel", "uLow", "uMid", "uHigh", "uCore", "uBright", "uRipple", "uWaves",
  "uConverge", "uScan", "uLinks", "uAlert"] as const;

interface Live { state: GlobeState; audio: AvatarProps["audio"]; still: boolean; top: number; bottom: number; redraw: () => void }

function start(canvas: HTMLCanvasElement, fragment: string, live: { current: Live }) {
  const tier = probe();
  const gl = tier && canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, powerPreference: "low-power" });
  if (!tier || !gl) return null;
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  const at = Object.fromEntries(UNIFORMS.map((n) => [n, gl.getUniformLocation(program, n)])) as Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>;

  const low = tier === "low", fps = low ? 30 : 48;
  const look = { ...LOOKS.idle }, voice = { level: 0, low: 0, mid: 0, high: 0 };
  let time = 4, flow = 0, phase = 0, alert = 0, raf = 0, last = 0, visible = true;

  const draw = (dt: number) => {
    const now = live.current, still = now.still;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    // o shader pinta cada pixel: resolução um pouco abaixo da tela poupa a placa de vídeo sem se notar
    const ratio = low ? 0.75 : Math.min(devicePixelRatio || 1, 1.5);
    const pw = Math.round(w * ratio), ph = Math.round(h * ratio);
    if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; gl.viewport(0, 0, pw, ph); }
    time += dt;
    approach(look, now.state, dt, still);
    follow(voice, still ? null : now.audio?.() ?? null, now.state, time, still ? 1 : dt);
    const level = still ? 0 : voice.level;
    alert += ((now.state === "alert" ? 1 : 0) - alert) * (still ? 1 : 1 - Math.exp(-3 * dt));
    flow += dt * (0.4 + look.orbit);
    phase += dt * (2 + level * 6);
    const free = Math.max(80, h - now.top - now.bottom);
    gl.uniform2f(at.uCenter, pw / 2, ph - (now.top + free / 2) * ratio);
    gl.uniform1f(at.uRadius, Math.min(free * 0.31, w * 0.3) * ratio);
    gl.uniform1f(at.uTime, time); gl.uniform1f(at.uFlow, flow); gl.uniform1f(at.uPhase, phase);
    gl.uniform1f(at.uLevel, level); gl.uniform1f(at.uLow, still ? 0 : voice.low); gl.uniform1f(at.uMid, still ? 0 : voice.mid); gl.uniform1f(at.uHigh, still ? 0 : voice.high);
    gl.uniform1f(at.uCore, look.core); gl.uniform1f(at.uBright, look.bright); gl.uniform1f(at.uRipple, look.ripple); gl.uniform1f(at.uWaves, look.waves);
    gl.uniform1f(at.uConverge, look.converge); gl.uniform1f(at.uScan, look.scan); gl.uniform1f(at.uLinks, look.links); gl.uniform1f(at.uAlert, alert);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  const loop = (now: number) => {
    raf = requestAnimationFrame(loop);
    if (now - last < 1000 / fps - 3) return;
    draw(Math.min(0.05, (now - last) / 1000));
    last = now;
  };
  const run = () => {
    cancelAnimationFrame(raf);
    if (!visible || document.hidden) return;
    if (live.current.still) { raf = requestAnimationFrame(() => draw(0)); return; }
    last = performance.now();
    raf = requestAnimationFrame(loop);
  };
  const ro = new ResizeObserver(run);
  ro.observe(canvas);
  const io = new IntersectionObserver(([e]) => { visible = !!e?.isIntersecting; run(); });
  io.observe(canvas);
  document.addEventListener("visibilitychange", run);
  live.current.redraw = run;
  run();
  return () => {
    cancelAnimationFrame(raf); ro.disconnect(); io.disconnect();
    document.removeEventListener("visibilitychange", run);
    live.current.redraw = () => {};
    gl.deleteProgram(program);
  };
}

function ShaderAvatar({ theme, fragment, state = "idle", audio, label, top = 0, bottom = 0 }: AvatarProps & { theme: "aurora" | "pulse"; fragment: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  const still = useReducedMotion();
  const live = useRef<Live>({ state, audio, still, top, bottom, redraw: () => {} });

  useEffect(() => {
    const was = live.current;
    live.current = { state, audio, still, top, bottom, redraw: was.redraw };
    // parado, cada mudança pede um quadro novo
    if (still || was.still !== still) was.redraw();
  }, [state, audio, still, top, bottom]);

  useEffect(() => {
    const el = canvas.current!;
    let stop: (() => void) | null = null;
    const boot = () => { stop?.(); stop = start(el, fragment, live); setFailed(!stop); };
    const lost = (e: Event) => { e.preventDefault(); stop?.(); stop = null; };
    el.addEventListener("webglcontextlost", lost);
    el.addEventListener("webglcontextrestored", boot);
    const id = requestAnimationFrame(boot);
    return () => { cancelAnimationFrame(id); el.removeEventListener("webglcontextlost", lost); el.removeEventListener("webglcontextrestored", boot); stop?.(); };
  }, [fragment]);

  return (
    <div role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true} data-avatar={theme} data-livia={state}
      className="pointer-events-none relative size-full overflow-hidden bg-[#03060f]">
      <canvas ref={canvas} className={`absolute inset-0 size-full ${failed ? "opacity-0" : ""}`} />
      {failed && <div className="absolute inset-0 grid place-items-center"><ThemeMark theme={theme} className="size-2/3 max-h-64 max-w-64 rounded-full" /></div>}
    </div>
  );
}

export const AuroraAvatar = (props: AvatarProps) => <ShaderAvatar {...props} theme="aurora" fragment={AURORA_FRAG} />;
export const PulseAvatar = (props: AvatarProps) => <ShaderAvatar {...props} theme="pulse" fragment={PULSE_FRAG} />;
