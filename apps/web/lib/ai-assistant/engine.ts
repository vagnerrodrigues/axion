import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { createBehavior, framing, type CharacterState, type Pose } from "./behavior.ts";
import type { Viseme } from "./visemes.ts";

export interface AssistantOptions { state?: CharacterState; level?: () => number; viseme?: () => Viseme | null; reducedMotion?: boolean }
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
uniform vec3 uEyeA, uEyeB; uniform float uRadius, uLight; uniform vec2 uGazeL, uGazeR;
varying vec3 vP;
void main() {
  vec3 c = vP.x > 0.0 ? uEyeA : uEyeB;
  vec2 d = (vP.xy - c.xy) / uRadius - (vP.x > 0.0 ? uGazeL : uGazeR) * vec2(0.2, 0.14);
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
// dentes quase apagados: só o bastante para a boca aberta não parecer um buraco
const TEETH_FRAG = /* glsl */ `
varying vec3 vP;
void main() {
  float front = smoothstep(-0.9, 0.35, vP.z);
  gl_FragColor = vec4(mix(vec3(0.0, 0.006, 0.012), vec3(0.075, 0.15, 0.2), front * front), 1.0);
}`;
// o ambiente atrás da personagem, desenhado nas unidades do modelo para halo e ombros ficarem no lugar certo
const SKY_VERT = /* glsl */ `
uniform vec3 uView; varying vec2 vP;
void main() {
  vP = vec2(position.x * 0.5 * uView.y * uView.z, uView.x + position.y * 0.5 * uView.y);
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;
const SKY_FRAG = /* glsl */ `
uniform float uLight, uRings, uTime; varying vec2 vP;
float glow(vec2 at, vec2 size) { vec2 d = (vP - at) / size; return exp(-dot(d, d)); }
void main() {
  float x = abs(vP.x);
  vec3 col = vec3(0.006, 0.014, 0.033);
  // luz azul difusa nas laterais
  col += vec3(0.0, 0.07, 0.19) * glow(vec2(vP.x < 0.0 ? -11.5 : 11.5, -1.5), vec2(5.5, 9.0));
  // halo atrás da cabeça e dois círculos quase apagados, para dar profundidade
  float r = length(vP - vec2(0.0, 0.9));
  col += vec3(0.0, 0.085, 0.21) * exp(-pow(r / 6.4, 2.0)) * (1.0 + uLight * 1.2);
  col += vec3(0.02, 0.17, 0.4) * (exp(-pow((r - 8.1) * 3.2, 2.0)) * 0.3 + exp(-pow((r - 10.4) * 4.0, 2.0)) * 0.14) * smoothstep(-7.0, 0.0, vP.y);
  // luz volumétrica atrás dos ombros, com feixes que se abrem para baixo
  float beam = 0.75 + 0.25 * sin((vP.x / (vP.y - 4.0)) * 26.0 + uTime * 0.05);
  col += vec3(0.0, 0.16, 0.42) * glow(vec2(vP.x < 0.0 ? -5.6 : 5.6, -6.8), vec2(3.6, 3.4)) * beam;
  col += vec3(0.0, 0.05, 0.14) * glow(vec2(0.0, -8.0), vec2(14.0, 3.5));
  // reflexo laranja discreto nas pontas dos ombros
  col += vec3(0.26, 0.075, 0.004) * glow(vec2(vP.x < 0.0 ? -6.3 : 6.3, -6.4), vec2(1.7, 0.9)) * (0.7 + uRings * 0.6);
  // vinheta e granulado (evita faixas no degradê)
  col *= 1.0 - 0.45 * smoothstep(9.0, 17.0, x);
  col += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
  gl_FragColor = vec4(col, 1.0);
}`;
const BODY_FRAG = /* glsl */ `
uniform sampler2D uMap; varying vec2 vUv;
void main() {
  vec2 q = vec2(vUv.x, 1.0 - vUv.y);
  float a = smoothstep(0.71, 0.84, q.y) * smoothstep(0.0, 0.1, q.x) * smoothstep(1.0, 0.9, q.x) * smoothstep(1.0, 0.95, q.y);
  float side = smoothstep(0.08, 0.42, abs(vUv.x - 0.5));
  vec3 col = texture2D(uMap, vUv).rgb + vec3(0.0, 0.035, 0.09) * side + vec3(0.02, 0.004, 0.0) * side * side;
  gl_FragColor = vec4(col, a);
}`;
const PLAIN_VERT = /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const BODY_VERT = /* glsl */ `
uniform vec2 uShoulders; uniform float uSway; varying vec2 vUv;
void main() {
  vUv = uv;
  float side = smoothstep(1.2, 4.8, abs(position.x));
  vec3 p = position;
  p.y += side * (position.x < 0.0 ? uShoulders.x : uShoulders.y) * 0.075;
  p.x += smoothstep(0.6, 3.0, abs(position.x)) * uSway * 0.04;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;
const RING_FRAG = /* glsl */ `
uniform float uTime, uRings, uSeed, uStrength, uGain; varying vec2 vUv;
void main() {
  float a = vUv.x * 6.2831;
  float flow = 0.55 + 0.45 * pow(0.5 + 0.5 * sin(a * 2.0 - uTime + uSeed), 3.0) + 0.5 * pow(0.5 + 0.5 * sin(a * 3.0 + uTime * 0.6 + uSeed * 2.0), 8.0);
  vec3 col = mix(vec3(1.0, 0.27, 0.02), vec3(1.0, 0.72, 0.28), max(0.0, flow - 0.8));
  gl_FragColor = vec4(col * flow * (0.75 + uRings * 0.9) * uStrength * uGain, 1.0);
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
    uMap: { value: map }, uMouthAt: { value: new THREE.Vector2(meta.mouth[0], meta.mouth[1]) }, uRings: { value: 0.35 }, uLight: { value: 0 }, uTime: { value: 0 }, uGazeL: { value: new THREE.Vector2() }, uGazeR: { value: new THREE.Vector2() },
    uShoulders: { value: new THREE.Vector2() }, uSway: { value: 0 }, uView: { value: new THREE.Vector3(0, 15.5, 1) },
    uEyeA: { value: new THREE.Vector3(...meta.eyes[0]![0]) }, uEyeB: { value: new THREE.Vector3(...meta.eyes[1]![0]) }, uRadius: { value: meta.eyes[0]![1] },
  };
  const material = (vertexShader: string, fragmentShader: string, extra: THREE.ShaderMaterialParameters = {}) => {
    const m = new THREE.ShaderMaterial({ uniforms, vertexShader, fragmentShader, ...extra });
    trash.push(m);
    return m;
  };
  const skin = material(SKIN_VERT, SKIN_FRAG, { transparent: true, side: THREE.DoubleSide });
  const eyes = material(EYE_VERT, EYE_FRAG);
  const teeth = material(EYE_VERT, TEETH_FRAG);
  const socket = new THREE.MeshBasicMaterial({ color: 0x010509 });
  trash.push(socket);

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
    mesh.material = name === "eyes" ? eyes : name === "teeth" ? teeth : name === "socket" ? socket : skin;
    mesh.frustumCulled = false;
    mesh.renderOrder = name === "skin" ? 2 : 1;
    inner.add(mesh);
    trash.push(mesh.geometry);
  }

  const skyGeo = new THREE.PlaneGeometry(2, 2);
  const sky = new THREE.Mesh(skyGeo, material(SKY_VERT, SKY_FRAG, { depthWrite: false, depthTest: false }));
  sky.renderOrder = -1;
  sky.frustumCulled = false;
  scene.add(sky);
  trash.push(skyGeo);

  const world = (x: number, y: number) => [(x - meta.image[0] / 2) / 100, (meta.image[1] / 2 - y) / 100] as const;
  // ombros: a parte de baixo da referência, atrás do pescoço
  const bodyGeo = new THREE.PlaneGeometry(meta.image[0] / 100, meta.image[1] / 100, 48, 24);
  const body = new THREE.Mesh(bodyGeo, material(BODY_VERT, BODY_FRAG, { transparent: true, depthWrite: false }));
  body.position.z = -1.2;
  body.renderOrder = 0;
  scene.add(body);
  trash.push(bodyGeo);

  const gains: { value: number }[] = [];
  const rings = RINGS.map(([x, y, rx, ry, z, strength], i) => {
    const group = new THREE.Group();
    const [wx, wy] = world(x, y);
    // atrás de toda a cabeça (senão o aro aparece por dentro da boca aberta), no mesmo tamanho na tela
    const depth = z - DEEPER, far = (EYE_DISTANCE - depth) / (EYE_DISTANCE - z);
    group.position.set(wx * far, wy * far, depth);
    group.scale.setScalar(far);
    const energy = { value: 1 };
    gains.push(energy);
    for (const [tube, gain] of [[0.034, 1], [0.16, 0.2]] as const) {
      const geo = new THREE.TorusGeometry(rx / 100, tube, 8, 160);
      const mat = new THREE.ShaderMaterial({
        uniforms: { uTime: uniforms.uTime, uRings: uniforms.uRings, uSeed: { value: i * 1.7 }, uGain: energy, uStrength: { value: strength * gain } },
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
    uniforms.uRings.value = p.rings; uniforms.uLight.value = p.light;
    uniforms.uGazeL.value.set(...p.gazeL); uniforms.uGazeR.value.set(...p.gazeR);
    uniforms.uShoulders.value.set(p.shoulders[0] + p.breath * 0.35, p.shoulders[1] + p.breath * 0.35); uniforms.uSway.value = p.sway;
    rings.forEach((g, i) => {
      const side = i % 2 ? 1 : -1, slow = 1 + (i % 3) * 0.23;
      // o aro é uma elipse: a órbita balança o plano (em profundidade), sem girar a forma
      g.rotation.set(
        Math.sin(orbit * 0.37 * slow + i) * 0.085 + Math.sin(orbit * 0.11 + i * 3.1) * 0.035,
        Math.sin(orbit * 0.29 * slow + i * 2.1) * 0.13,
        Math.sin(orbit * 0.21 + i) * 0.045 * side,
      );
      // cintilação lenta de cada aro, onda para fora ao processar e leve reação à voz
      gains[i]!.value = 1 + 0.12 * Math.sin(time * (0.6 + i * 0.07) + i * 4.2) + p.pulse * 0.45 * Math.sin(time * 3.4 - i * 0.75) + p.voice * 0.18 * Math.sin(time * 6 + i * 1.3);
    });
  };
  function frame(dt: number) {
    if (lost || disposed) return;
    time += dt;
    const pose = behave({ state: o.state, time, dt: dt || 1, level: o.level?.() ?? 0, viseme: o.viseme?.() ?? null, pointer, still: o.reducedMotion });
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
    uniforms.uView.value.set(view.cy, view.h, w / h);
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
