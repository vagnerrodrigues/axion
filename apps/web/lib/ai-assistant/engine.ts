import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { createBehavior, framing, type CharacterState, type Pose } from "./behavior.ts";

export interface AssistantOptions { state?: CharacterState; level?: () => number; reducedMotion?: boolean }
export interface Assistant { update(o: AssistantOptions): void; dispose(): void }
const BASE = "/ai-assistant/";

const SKIN_VERT = /* glsl */ `
#include <morphtarget_pars_vertex>
varying vec2 vUv; varying vec3 vN, vW;
void main() {
  vec3 transformed = vec3(position);
  #include <morphtarget_vertex>
  vUv = uv; vN = normalize(normalMatrix * normal);
  vW = (modelMatrix * vec4(transformed, 1.0)).xyz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(transformed, 1.0);
}`;
const SKIN_FRAG = /* glsl */ `
uniform sampler2D uMap; uniform float uRings, uLight; uniform vec2 uMouthAt;
varying vec2 vUv; varying vec3 vN, vW;
void main() {
  vec3 photo = texture2D(uMap, vec2(vUv.x, 1.0 - vUv.y)).rgb;
  float facing = clamp(vN.z, 0.0, 1.0), rim = pow(1.0 - facing, 3.0) * smoothstep(1.1, 2.0, length(vW.xy - uMouthAt)); // sem reflexo dentro da boca
  // de frente é a pele da referência; nas laterais, o azul escuro com o reflexo laranja dos aros
  vec3 side = vec3(0.012, 0.045, 0.085) + vec3(1.0, 0.33, 0.04) * rim * 0.75;
  vec3 col = mix(side, photo, smoothstep(0.08, 0.42, facing));
  col += vec3(1.0, 0.36, 0.05) * rim * uRings * 0.45;
  col += vec3(0.0, 0.14, 0.24) * uLight * facing * facing;
  gl_FragColor = vec4(col, smoothstep(-6.4, -4.4, vW.y));
}`;
const EYE_VERT = /* glsl */ `
#include <morphtarget_pars_vertex>
varying vec3 vP;
void main() {
  vec3 transformed = vec3(position);
  #include <morphtarget_vertex>
  vP = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(transformed, 1.0);
}`;
const EYE_FRAG = /* glsl */ `
uniform vec3 uEyeA, uEyeB; uniform float uRadius, uLight; uniform vec2 uGaze;
varying vec3 vP;
void main() {
  vec3 c = vP.x > 0.0 ? uEyeA : uEyeB;
  vec2 d = (vP.xy - c.xy) / uRadius - uGaze * vec2(0.2, 0.14);
  float r = length(d);
  vec3 col = mix(vec3(0.2, 0.36, 0.47), vec3(0.04, 0.1, 0.17), smoothstep(0.3, 0.9, length((vP.xy - c.xy) / uRadius)));
  float iris = smoothstep(0.43, 0.39, r);
  vec3 ic = mix(vec3(0.16, 0.66, 0.85), vec3(0.015, 0.14, 0.26), smoothstep(0.08, 0.42, r));
  ic += vec3(0.5, 0.18, 0.02) * smoothstep(0.25, 0.4, r) * smoothstep(0.1, -0.35, d.y);
  col = mix(col, ic * (1.0 + uLight), iris);
  col = mix(col, vec3(0.0, 0.008, 0.016), smoothstep(0.17, 0.13, r));
  col += vec3(0.85, 0.95, 1.0) * smoothstep(0.075, 0.02, length(d - vec2(-0.13, 0.15)));
  // sombra da pálpebra de cima
  col *= 1.0 - 0.4 * smoothstep(0.0, 0.36, (vP.y - c.y) / uRadius);
  gl_FragColor = vec4(col, 1.0);
}`;
const BODY_FRAG = /* glsl */ `
uniform sampler2D uMap; varying vec2 vUv;
void main() {
  vec2 q = vec2(vUv.x, 1.0 - vUv.y);
  float a = smoothstep(0.71, 0.84, q.y) * smoothstep(0.0, 0.1, q.x) * smoothstep(1.0, 0.9, q.x) * smoothstep(1.0, 0.95, q.y);
  gl_FragColor = vec4(texture2D(uMap, vUv).rgb, a);
}`;
const PLAIN_VERT = /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const RING_FRAG = /* glsl */ `
uniform float uTime, uRings, uSeed, uStrength; varying vec2 vUv;
void main() {
  float a = vUv.x * 6.2831;
  float flow = 0.55 + 0.45 * pow(0.5 + 0.5 * sin(a * 2.0 - uTime + uSeed), 3.0) + 0.5 * pow(0.5 + 0.5 * sin(a * 3.0 + uTime * 0.6 + uSeed * 2.0), 8.0);
  vec3 col = mix(vec3(1.0, 0.27, 0.02), vec3(1.0, 0.72, 0.28), max(0.0, flow - 0.8));
  gl_FragColor = vec4(col * flow * (0.75 + uRings * 0.9) * uStrength, 1.0);
}`;

// Aros medidos na imagem de referência (pixels de 1400×1747): centro, raios e profundidade.
const RINGS: [x: number, y: number, rx: number, ry: number, z: number, strength: number][] = [
  [705, 700, 575, 472, -2.6, 0.95], [700, 660, 520, 410, -3.0, 0.7], [712, 640, 392, 372, -1.9, 0.6],
  [420, 940, 318, 400, -2.4, 0.95], [1000, 940, 318, 400, -2.4, 0.95],
  [455, 915, 248, 300, -2.9, 0.75], [965, 915, 248, 300, -2.9, 0.75],
  [475, 925, 214, 262, -3.3, 0.6], [945, 925, 214, 262, -3.3, 0.6],
  [492, 935, 180, 224, -3.7, 0.5], [928, 935, 180, 224, -3.7, 0.5],
];

const DEEPER = 3.5, EYE_DISTANCE = 55;

/** Monta a personagem no canvas. Rejeita sem WebGL ou sem o modelo (quem chama mostra o avatar anterior). */
export async function createAssistant(canvas: HTMLCanvasElement, initial: AssistantOptions = {}): Promise<Assistant> {
  let o = { state: "idle" as CharacterState, reducedMotion: false, ...initial };
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: "low-power" });
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace; // as cores já são as finais
  const trash: { dispose(): void }[] = [renderer];
  const load = async () => Promise.all([
    new GLTFLoader().loadAsync(`${BASE}assistant.glb`),
    new THREE.TextureLoader().loadAsync(`${BASE}reference.jpg`),
  ]);
  const [gltf, map] = await load().catch((e) => { renderer.dispose(); throw e; });
  map.anisotropy = 4;
  trash.push(map);
  const meta = gltf.scene.userData as { eyes: [[number, number, number], number][]; image: [number, number]; mouth: [number, number, number] };

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(16, 1, 1, 400);
  const uniforms = {
    uMap: { value: map }, uMouthAt: { value: new THREE.Vector2(meta.mouth[0], meta.mouth[1]) }, uRings: { value: 0.35 }, uLight: { value: 0 }, uTime: { value: 0 }, uGaze: { value: new THREE.Vector2() },
    uEyeA: { value: new THREE.Vector3(...meta.eyes[0]![0]) }, uEyeB: { value: new THREE.Vector3(...meta.eyes[1]![0]) }, uRadius: { value: meta.eyes[0]![1] },
  };
  const material = (vertexShader: string, fragmentShader: string, extra: THREE.ShaderMaterialParameters = {}) => {
    const m = new THREE.ShaderMaterial({ uniforms, vertexShader, fragmentShader, ...extra });
    trash.push(m);
    return m;
  };
  const skin = material(SKIN_VERT, SKIN_FRAG, { transparent: true, side: THREE.DoubleSide });
  const eyes = material(EYE_VERT, EYE_FRAG);
  const teeth = new THREE.MeshBasicMaterial({ color: 0x0a2233 });
  trash.push(teeth);

  // cabeça gira em torno do pescoço
  const PIVOT = new THREE.Vector3(0, -4, -2);
  const head = new THREE.Group(), inner = new THREE.Group();
  head.position.copy(PIVOT);
  inner.position.copy(PIVOT).multiplyScalar(-1);
  head.add(inner);
  scene.add(head);
  const faces: THREE.Mesh[] = [];
  gltf.scene.traverse((n) => { if ((n as THREE.Mesh).isMesh) faces.push(n as THREE.Mesh); });
  for (const mesh of faces) {
    const name = mesh.name.split("_")[0];
    (mesh.material as THREE.Material).dispose();
    mesh.material = name === "eyes" ? eyes : name === "teeth" ? teeth : skin;
    mesh.frustumCulled = false;
    mesh.renderOrder = name === "skin" ? 2 : 1;
    inner.add(mesh);
    trash.push(mesh.geometry);
  }

  const world = (x: number, y: number) => [(x - meta.image[0] / 2) / 100, (meta.image[1] / 2 - y) / 100] as const;
  // ombros: a parte de baixo da referência, atrás do pescoço
  const bodyGeo = new THREE.PlaneGeometry(meta.image[0] / 100, meta.image[1] / 100);
  const body = new THREE.Mesh(bodyGeo, material(PLAIN_VERT, BODY_FRAG, { transparent: true, depthWrite: false }));
  body.position.z = -1.2;
  body.renderOrder = 0;
  scene.add(body);
  trash.push(bodyGeo);

  const rings = RINGS.map(([x, y, rx, ry, z, strength], i) => {
    const group = new THREE.Group();
    const [wx, wy] = world(x, y);
    // atrás de toda a cabeça (senão o aro aparece por dentro da boca aberta), no mesmo tamanho na tela
    const depth = z - DEEPER, far = (EYE_DISTANCE - depth) / (EYE_DISTANCE - z);
    group.position.set(wx * far, wy * far, depth);
    group.scale.setScalar(far);
    for (const [tube, gain] of [[0.034, 1], [0.16, 0.2]] as const) {
      const geo = new THREE.TorusGeometry(rx / 100, tube, 8, 160);
      const mat = new THREE.ShaderMaterial({
        uniforms: { uTime: uniforms.uTime, uRings: uniforms.uRings, uSeed: { value: i * 1.7 }, uStrength: { value: strength * gain } },
        vertexShader: PLAIN_VERT, fragmentShader: RING_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      });
      const ring = new THREE.Mesh(geo, mat);
      ring.scale.y = ry / rx;
      ring.renderOrder = 4;
      group.add(ring);
      trash.push(geo, mat);
    }
    scene.add(group);
    return group;
  });

  const behave = createBehavior();
  let time = 0, orbit = 0, raf = 0, last = 0, visible = true, lost = false, disposed = false;
  let pointer: [number, number] | null = null;
  const onPointer = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    pointer = [Math.max(-1, Math.min(1, (e.clientX - r.left - r.width / 2) / (innerWidth / 2))), Math.max(-1, Math.min(1, (r.top + r.height / 2 - e.clientY) / (innerHeight / 2)))];
  };

  const apply = (p: Pose) => {
    for (const mesh of faces) {
      const names = mesh.morphTargetDictionary;
      if (!names || !mesh.morphTargetInfluences) continue;
      for (const [name, value] of Object.entries(p.face)) if (name in names) mesh.morphTargetInfluences[names[name]!] = value;
    }
    head.rotation.set(p.head[0], p.head[1], p.head[2]);
    head.position.y = PIVOT.y + p.breath * 0.035;
    body.scale.y = 1 + p.breath * 0.003;
    uniforms.uRings.value = p.rings; uniforms.uLight.value = p.light; uniforms.uGaze.value.set(...p.gaze);
    rings.forEach((g, i) => {
      const side = i % 2 ? 1 : -1;
      g.rotation.set(Math.sin(orbit * 0.37 + i) * 0.07, Math.sin(orbit * 0.29 + i * 2.1) * 0.11, side * orbit * 0.05);
      // o aro é uma elipse: a órbita balança o plano, sem girar a forma
      g.rotation.z = Math.sin(orbit * 0.21 + i) * 0.045 * side;
    });
  };
  function frame(dt: number) {
    if (lost || disposed) return;
    time += dt;
    const pose = behave({ state: o.state, time, dt: dt || 1, level: o.level?.() ?? 0, pointer, still: o.reducedMotion });
    orbit += dt * pose.orbit;
    uniforms.uTime.value = orbit * 1.6;
    apply(pose);
    renderer.render(scene, camera);
  }
  const resize = () => {
    const w = canvas.clientWidth || 300, h = canvas.clientHeight || 300;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    renderer.setSize(w, h, false);
    const view = framing(w, h);
    camera.aspect = w / h;
    camera.position.set(0, view.cy, view.h / 2 / Math.tan((camera.fov * Math.PI) / 360));
    camera.lookAt(0, view.cy, 0);
    camera.updateProjectionMatrix();
    frame(0);
  };
  const loop = (now: number) => {
    raf = requestAnimationFrame(loop);
    if (now - last < 30) return; // 30 quadros por segundo bastam e poupam a placa de vídeo
    frame(Math.min(0.05, (now - last) / 1000));
    last = now;
  };
  const run = () => {
    cancelAnimationFrame(raf); raf = 0;
    if (!visible || document.hidden || lost || disposed) return;
    if (o.reducedMotion) { frame(0); return; }
    last = performance.now(); raf = requestAnimationFrame(loop);
  };
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);
  const io = new IntersectionObserver(([e]) => { visible = !!e?.isIntersecting; run(); });
  io.observe(canvas);
  const onLost = (e: Event) => { e.preventDefault(); lost = true; run(); };
  const onRestored = () => { lost = false; resize(); run(); };
  canvas.addEventListener("webglcontextlost", onLost);
  canvas.addEventListener("webglcontextrestored", onRestored);
  document.addEventListener("visibilitychange", run);
  window.addEventListener("pointermove", onPointer, { passive: true });
  resize(); run();

  return {
    update(next) {
      o = { ...o, ...next };
      if (o.reducedMotion) frame(0);
      run();
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(raf); ro.disconnect(); io.disconnect();
      canvas.removeEventListener("webglcontextlost", onLost); canvas.removeEventListener("webglcontextrestored", onRestored);
      document.removeEventListener("visibilitychange", run); window.removeEventListener("pointermove", onPointer);
      trash.forEach((x) => x.dispose());
    },
  };
}
