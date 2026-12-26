"use client";

/**
 * O globo holográfico da Lívia, em R3F. Os objetos são criados uma vez por nível de qualidade e todo o
 * movimento acontece nos shaders: a cada quadro só mudam alguns números, sem renderizar o React de novo.
 */
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { arc, continents, network, onSphere, seeded, type V3 } from "@/lib/livia/geometry";
import { approach, follow, frame, LOOKS, type AudioFrame, type GlobeState, type Look, type Quality, type Voice } from "@/lib/livia/state";
import * as S from "./shaders";

export interface Live { state: GlobeState; audio: () => AudioFrame | null; still: boolean; top: number; bottom: number }

const BLOOM = 0.34, BASE_Y = -1.72, FOV = 26, PITCH = 0.17; // olha um pouco de cima: os anéis da base viram elipses
const TIERS = {
  high: { samples: 46000, nodes: 120, dust: 520, converge: 420, dpr: 1.75, fps: 60, bloom: true },
  low: { samples: 17000, nodes: 60, dust: 160, converge: 160, dpr: 1.25, fps: 30, bloom: false },
} as const;

// inclinação das órbitas (x, z), raios, velocidade dos pontos e força do traço
const ORBITS: { tilt: [number, number]; rx: number; rz: number; speed: number; strength: number; comets: number }[] = [
  { tilt: [0.20, 0.27], rx: 1.78, rz: 1.62, speed: 0.55, strength: 0.95, comets: 2 },
  { tilt: [-0.12, -0.17], rx: 1.70, rz: 1.45, speed: -0.42, strength: 0.6, comets: 2 },
  { tilt: [0.05, -0.02], rx: 1.52, rz: 1.38, speed: 0.34, strength: 0.4, comets: 1 },
  { tilt: [1.22, 0.55], rx: 1.36, rz: 1.30, speed: -0.3, strength: 0.22, comets: 1 },
];

const geometry = (attributes: Record<string, [ArrayLike<number>, number]>) => {
  const g = new THREE.BufferGeometry();
  for (const [name, [data, size]] of Object.entries(attributes)) g.setAttribute(name, new THREE.BufferAttribute(Float32Array.from(data), size));
  return g;
};
const lines = (pairs: [V3, V3][], lift: number, steps: number) => {
  const position: number[] = [], t: number[] = [], seed: number[] = [];
  pairs.forEach(([a, b], n) => {
    const p = arc(a, b, lift, steps);
    for (let i = 0; i < steps; i++) {
      position.push(...p[i]!, ...p[i + 1]!);
      t.push(i / steps, (i + 1) / steps);
      seed.push(n + 1, n + 1);
    }
  });
  return geometry({ position: [position, 3], aT: [t, 1], aSeed: [seed, 1] });
};
const shell = (count: number, random: () => number, radius: () => number) => {
  const position: number[] = [], seed: number[] = [];
  for (let i = 0; i < count; i++) {
    position.push(...onSphere((Math.asin(random() * 2 - 1) * 180) / Math.PI, random() * 360, radius()));
    seed.push(random());
  }
  return geometry({ position: [position, 3], aSeed: [seed, 1] });
};

const newMotion = () => ({
  look: { ...LOOKS.idle }, voice: { level: 0, low: 0, mid: 0, high: 0 }, time: 0, angle: 1.0, flow: 0, phase: 0,
  pointer: null as [number, number] | null, tilt: [0, 0] as [number, number], hover: 0, frames: 0, spent: 0,
});
type Motion = ReturnType<typeof newMotion>;
interface Tick { state: GlobeState; look: Look; voice: Voice; level: number; still: boolean; dt: number; width: number; height: number; top: number; bottom: number }

function build(tier: Quality) {
  const q = TIERS[tier], random = seeded();
  const u = {
    uTime: { value: 0 }, uScale: { value: 500 }, uBright: { value: 0.7 }, uCore: { value: 0.6 }, uScan: { value: 0 }, uWaves: { value: 0 },
    uRipple: { value: 0 }, uConverge: { value: 0 }, uLinks: { value: 0 }, uLevel: { value: 0 }, uLow: { value: 0 }, uMid: { value: 0 },
    uHigh: { value: 0 }, uPhase: { value: 0 }, uHover: { value: 0 }, uFlow: { value: 0 }, uBase: { value: 1 }, uRadius: { value: 300 },
    uSize: { value: new THREE.Vector2(1, 1) }, uCenter: { value: new THREE.Vector2() }, uFloor: { value: new THREE.Vector2() },
  };
  const trash: { dispose(): void }[] = [];
  const keep = <T extends { dispose(): void }>(x: T) => { trash.push(x); return x; };
  const material = (vertexShader: string, fragmentShader: string, extra: Record<string, THREE.IUniform> = {}, more: THREE.ShaderMaterialParameters = {}) =>
    keep(new THREE.ShaderMaterial({ uniforms: { ...u, ...extra }, vertexShader, fragmentShader, transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending, ...more }));
  const add = <T extends THREE.Object3D>(parent: THREE.Object3D, child: T, order = 1) => { child.renderOrder = order; child.frustumCulled = false; parent.add(child); return child; };

  const root = new THREE.Group();
  const sky = keep(new THREE.PlaneGeometry(2, 2));
  add(root, new THREE.Mesh(sky, material(S.SKY_VERT, S.SKY_FRAG, {}, { blending: THREE.NoBlending, transparent: false })), -10);

  // --- base holográfica ---
  const base = add(root, new THREE.Group());
  base.position.y = BASE_Y;
  const disc = add(base, new THREE.Mesh(keep(new THREE.PlaneGeometry(4.3, 4.3)), material(S.PLAIN, S.DISC_FRAG)), -5);
  disc.rotation.x = -Math.PI / 2;
  ([[0.56, 0.05, 0.022, 1], [0.56, -0.02, 0.008, 0.5], [1.0, 0, 0.012, 0.75], [1.34, -0.05, 0.02, 0.55], [1.34, -0.1, 0.006, 0.35], [1.78, -0.08, 0.008, 0.4], [2.15, -0.09, 0.006, 0.28]] as const)
    .forEach(([r, y, tube, strength], i) => {
      const ring = add(base, new THREE.Mesh(keep(new THREE.TorusGeometry(r, tube, 6, 180)), material(S.PLAIN, S.FLOW_FRAG, { uTime: u.uFlow, uSeed: { value: i * 2.3 }, uStrength: { value: strength } }, { side: THREE.DoubleSide })), -4);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = y;
    });
  const height = -BASE_Y - 0.72;
  const cone = add(base, new THREE.Mesh(keep(new THREE.CylinderGeometry(0.86, 0.34, height, 96, 1, true)), material(S.PLAIN, S.CONE_FRAG, {}, { side: THREE.DoubleSide })), -3);
  cone.position.y = height / 2;
  const beam = add(base, new THREE.Mesh(keep(new THREE.PlaneGeometry(0.5, height + 0.5)), material(S.PLAIN, S.BEAM_FRAG)), -2);
  beam.position.y = (height + 0.5) / 2;

  // --- ambiente ---
  const dust = shell(q.dust, random, () => 1.5 + random() * 1.7);
  add(root, new THREE.Points(keep(dust), material(S.DUST_VERT, S.DOT_FRAG)), -1);

  // --- globo ---
  const tilt = add(root, new THREE.Group());
  const core = add(tilt, new THREE.Mesh(keep(new THREE.PlaneGeometry(2.3, 2.3)), material(S.PLAIN, S.CORE_FRAG)), 0);
  const waves = add(tilt, new THREE.Mesh(keep(new THREE.PlaneGeometry(3.8, 3.8)), material(S.PLAIN, S.WAVE_FRAG)), 6);
  const spin = add(tilt, new THREE.Group());
  const { land, sea } = continents(q.samples);
  const dots = (data: Float32Array, size: number, alpha: number, order: number) =>
    add(spin, new THREE.Points(keep(geometry({ position: [data, 3] })), material(S.DOTS_VERT, S.DOT_FRAG, { uSize: { value: size }, uAlpha: { value: alpha } })), order);
  dots(sea, 0.0065, tier === "high" ? 0.07 : 0.12, 1);
  dots(land, tier === "high" ? 0.0112 : 0.019, 0.8, 3);
  const net = network(q.nodes, random);
  add(spin, new THREE.LineSegments(keep(lines(net.links, 0.012, 6)), material(S.LINKS_VERT, S.LINKS_FRAG)), 2);
  add(spin, new THREE.LineSegments(keep(lines(net.jumps, 0.3, 26)), material(S.LINKS_VERT, S.JUMPS_FRAG)), 5);
  dots(Float32Array.from(net.points.flat()), 0.024, 0.85, 4);
  // meridianos e paralelos, quase apagados
  const grid: [V3, V3][] = [];
  for (let lat = -60; lat <= 60; lat += 30) for (let lon = 0; lon < 360; lon += 10) grid.push([onSphere(lat, lon), onSphere(lat, lon + 10)]);
  for (let lon = 0; lon < 360; lon += 30) for (let lat = -80; lat < 80; lat += 10) grid.push([onSphere(lat, lon), onSphere(lat + 10, lon)]);
  const gridGeo = keep(geometry({ position: [grid.flat(2), 3] }));
  add(spin, new THREE.LineSegments(gridGeo, keep(new THREE.LineBasicMaterial({ color: new THREE.Color().setRGB(0.05, 0.3, 0.9), transparent: true, opacity: 0.09, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false }))), 1);

  const sphere = keep(new THREE.SphereGeometry(1, 64, 48));
  add(tilt, new THREE.Mesh(sphere, material(S.RIM_VERT, S.RIM_FRAG, { uPower: { value: 2.6 }, uStrength: { value: 0.6 } })), 2);
  add(tilt, new THREE.Mesh(sphere, material(S.RIM_VERT, S.HALO_FRAG, {}, { side: THREE.BackSide })), 1).scale.setScalar(1.2);

  add(tilt, new THREE.Points(keep(shell(q.converge, random, () => 1)), material(S.CONVERGE_VERT, S.DOT_FRAG)), 7);

  // --- órbitas e os pontos de luz que as percorrem ---
  const orbits = ORBITS.map((o, i) => {
    const group = add(tilt, new THREE.Group());
    group.rotation.set(o.tilt[0], 0, o.tilt[1]);
    for (const [tube, strength] of [[0.0045, 1], [0.022, 0.16]] as const) {
      const ring = add(group, new THREE.Mesh(keep(new THREE.TorusGeometry(o.rx, tube, 6, 220)), material(S.PLAIN, S.FLOW_FRAG, { uTime: u.uFlow, uSeed: { value: i * 1.9 }, uStrength: { value: o.strength * strength } })), 5);
      ring.rotation.x = Math.PI / 2;
      ring.scale.y = o.rz / o.rx;
    }
    const at: number[] = [], tail: number[] = [];
    for (let c = 0; c < o.comets; c++) {
      const start = random() * Math.PI * 2;
      for (let k = 0; k < 26; k++) { at.push(start + (c * Math.PI * 2) / o.comets); tail.push(k / 26); }
    }
    const angle = { value: 0 };
    add(group, new THREE.Points(keep(geometry({ position: [new Array(at.length * 3).fill(0), 3], aAt: [at, 1], aTail: [tail, 1] })),
      material(S.COMET_VERT, S.DOT_FRAG, { uTime: angle, uRadii: { value: new THREE.Vector2(o.rx, o.rz) } })), 8);
    return { group, angle, ...o };
  });

  /** Um quadro: move números, grupos e câmera. */
  function draw(m: Motion, f: Tick, cam: THREE.PerspectiveCamera, ratio: number) {
    const { look, voice, level, still, dt, width, height } = f;
    const view = frame({ width, height, top: f.top, bottom: f.bottom });
    u.uTime.value = m.time; u.uFlow.value = m.flow; u.uPhase.value = m.phase;
    u.uBright.value = look.bright * (f.state === "idle" ? 0.95 + 0.05 * Math.sin(m.time * 0.8) : 1) * (1 + 0.06 * Math.sin(m.time * 2.4) * look.ripple);
    u.uCore.value = look.core; u.uScan.value = look.scan; u.uWaves.value = look.waves; u.uRipple.value = look.ripple;
    u.uConverge.value = still ? 0 : look.converge; u.uLinks.value = look.links;
    u.uLevel.value = level; u.uLow.value = voice.low; u.uMid.value = voice.mid; u.uHigh.value = voice.high;

    // mouse: inclinação e parallax pequenos; sem mouse, uma deriva lenta
    const p = still ? null : m.pointer;
    const tx = p ? p[0] : still ? 0 : Math.sin(m.time * 0.21) * 0.35, ty = p ? p[1] : still ? 0 : Math.sin(m.time * 0.16) * 0.2;
    const ease = 1 - Math.exp(-2.2 * dt);
    m.tilt[0] += (tx - m.tilt[0]) * ease; m.tilt[1] += (ty - m.tilt[1]) * ease;
    m.hover += ((p ? Math.max(0, 1 - Math.hypot(p[0], p[1]) * 2.2) : 0) - m.hover) * ease;
    u.uHover.value = m.hover;
    tilt.rotation.set(m.tilt[1] * 0.09, m.tilt[0] * 0.14, 0);
    tilt.position.y = Math.sin(m.time * 0.9) * 0.018;
    spin.rotation.set(0.12, m.angle, 0);
    base.visible = view.base;
    u.uBase.value = view.base ? 1 : 0;
    orbits.forEach((o, i) => {
      if (!still) o.angle.value += dt * o.speed * look.orbit * 1.5;
      o.group.rotation.z = o.tilt[1] + Math.sin(m.flow * 0.11 + i * 2.1) * 0.045;
      o.group.rotation.x = o.tilt[0] + Math.sin(m.flow * 0.09 + i * 1.3) * 0.035;
    });

    // câmera: cabe tudo na área livre do palco, deslocada para não ficar atrás dos controles
    const distance = (view.unit * height) / 2 / Math.tan((FOV * Math.PI) / 360);
    cam.fov = FOV; cam.aspect = width / height; cam.near = 0.5; cam.far = distance + 20;
    cam.position.set(m.tilt[0] * 0.18, view.centerY + Math.sin(PITCH) * distance - m.tilt[1] * 0.12, Math.cos(PITCH) * distance);
    cam.lookAt(0, view.centerY, 0);
    cam.setViewOffset(width, height, 0, -view.shift, width, height);
    core.quaternion.copy(cam.quaternion); waves.quaternion.copy(cam.quaternion);

    u.uScale.value = (height * ratio) / (2 * Math.tan((FOV * Math.PI) / 360));
    u.uSize.value.set(width * ratio, height * ratio);
    u.uRadius.value = ratio / view.unit;
    const onScreen = (y: number, out: THREE.Vector2) => {
      cam.updateMatrixWorld();
      const v = new THREE.Vector3(0, y, 0).project(cam);
      out.set(((v.x + 1) / 2) * width * ratio, ((v.y + 1) / 2) * height * ratio);
    };
    onScreen(0, u.uCenter.value); onScreen(BASE_Y, u.uFloor.value);
  }

  return { root, draw, dispose: () => trash.forEach((x) => x.dispose()) };
}

function createBloom(gl: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) {
  const composer = new EffectComposer(gl, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 }));
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), BLOOM, 0.42, 0.55);
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(bloom);
  return {
    render: () => composer.render(),
    resize(width: number, height: number, dpr: number) {
      composer.setPixelRatio(dpr); composer.setSize(width, height);
      // no palco pequeno o mesmo brilho estouraria o globo
      bloom.strength = BLOOM * Math.max(0.35, Math.min(1, height / 700));
    },
    dispose() { composer.passes.forEach((p) => p.dispose()); composer.dispose(); },
  };
}

function Scene({ live, tier, onSlow }: { live: RefObject<Live>; tier: Quality; onSlow: () => void }) {
  const get = useThree((s) => s.get);
  const width = useThree((s) => s.size.width), height = useThree((s) => s.size.height), dpr = useThree((s) => s.viewport.dpr);
  const world = useMemo(() => build(tier), [tier]);
  useEffect(() => () => world.dispose(), [world]);

  const post = useMemo(() => {
    if (!TIERS[tier].bloom) return null;
    const { gl, scene, camera } = get();
    return createBloom(gl, scene, camera);
  }, [tier, get]);
  useEffect(() => () => post?.dispose(), [post]);
  useEffect(() => { post?.resize(width, height, dpr); }, [post, width, height, dpr]);

  const motion = useRef(newMotion());

  useEffect(() => {
    const move = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const r = get().gl.domElement.getBoundingClientRect();
      const x = (e.clientX - r.left - r.width / 2) / (innerWidth / 2), y = (e.clientY - r.top - r.height / 2) / (innerHeight / 2);
      motion.current.pointer = [Math.max(-1, Math.min(1, x)), Math.max(-1, Math.min(1, y))];
    };
    const leave = () => { motion.current.pointer = null; };
    addEventListener("pointermove", move, { passive: true });
    document.documentElement.addEventListener("pointerleave", leave);
    return () => { removeEventListener("pointermove", move); document.documentElement.removeEventListener("pointerleave", leave); };
  }, [get]);

  useFrame(({ gl, scene, camera }, delta) => {
    const m = motion.current, now = live.current, still = now.still;
    const dt = still ? 0 : Math.min(0.05, delta);
    // quadros lentos por alguns segundos seguidos: passa para a versão leve
    if (!still && tier === "high" && delta < 0.5) {
      m.frames++; m.spent += delta;
      if (m.frames === 150) { if (m.spent / m.frames > 1 / 34) onSlow(); m.frames = 0; m.spent = 0; }
    }
    m.time += dt;
    const look = approach(m.look, now.state, dt, still);
    const voice = follow(m.voice, still ? null : now.audio(), now.state, m.time, dt);
    const level = still ? 0 : voice.level;
    m.angle += dt * look.spin; m.flow += dt * (0.5 + look.orbit * 1.3); m.phase += dt * (3 + level * 7);

    world.draw(m, { state: now.state, look, voice, level, still, dt, width, height, top: now.top, bottom: now.bottom }, camera as THREE.PerspectiveCamera, gl.getPixelRatio());
    if (post) post.render(); else gl.render(scene, camera);
  }, 1);

  return <primitive object={world.root} />;
}

/** Conduz os quadros: limita a taxa, para quando a tela não está visível e, sem movimento, desenha só o necessário. */
function Driver({ live, tier, version }: { live: RefObject<Live>; tier: Quality; version: string }) {
  const advance = useThree((s) => s.advance), get = useThree((s) => s.get);
  const width = useThree((s) => s.size.width), height = useThree((s) => s.size.height);
  useEffect(() => {
    const canvas = get().gl.domElement;
    let raf = 0, last = 0, visible = true;
    const step = () => advance(performance.now() / 1000);
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (now - last < 1000 / TIERS[tier].fps - 3) return;
      last = now;
      step();
    };
    const run = () => {
      cancelAnimationFrame(raf);
      if (!visible || document.hidden) return;
      if (live.current.still) raf = requestAnimationFrame(step);
      else raf = requestAnimationFrame(loop);
    };
    const io = new IntersectionObserver(([e]) => { visible = !!e?.isIntersecting; run(); });
    io.observe(canvas);
    document.addEventListener("visibilitychange", run);
    run();
    return () => { cancelAnimationFrame(raf); io.disconnect(); document.removeEventListener("visibilitychange", run); };
  }, [advance, get, live, tier, version, width, height]);
  return null;
}

export default function GlobeScene({ live, initial, version }: { live: RefObject<Live>; initial: Quality; version: string }) {
  const [tier, setTier] = useState(initial);
  return (
    <Canvas frameloop="never" linear flat dpr={[1, TIERS[tier].dpr]} data-quality={tier}
      gl={{ antialias: tier === "high", alpha: false, powerPreference: "low-power" }} camera={{ fov: FOV, position: [0, 0, 8] }}
      style={{ position: "absolute", inset: 0, pointerEvents: "none" }} resize={{ scroll: false, offsetSize: true }}>
      <Scene live={live} tier={tier} onSlow={() => setTier("low")} />
      <Driver live={live} tier={tier} version={version} />
    </Canvas>
  );
}
