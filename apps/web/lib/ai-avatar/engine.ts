import * as THREE from "three";
import { bodyMesh, eyeCenter, faceVertices, FEATURES, headMesh, LEFT_EYE, random, RIGHT_EYE, sampleSurface, subdivide, vertexNormals, type Mesh, type Vec } from "./geometry.ts";

export type AvatarState = "idle" | "thinking" | "processing" | "responding" | "success" | "error";
export interface AvatarOptions {
  state?: AvatarState;
  /** Brilho geral, 0.3 a 1.8. */
  intensity?: number;
  /** Velocidade das animações, 0 a 2. */
  speed?: number;
  /** Volume da voz/resposta (0 a 1), para sincronizar a fala. Sem ele, o ritmo é simulado. */
  level?: () => number;
  quality?: "auto" | "high" | "low";
  reducedMotion?: boolean;
}

// Deformação comum à superfície e às partículas: boca ao responder e expansão no sucesso.
const DEFORM = /* glsl */ `
uniform float uTime, uMouth, uBurst, uWave, uError, uIntensity;
vec3 deform(vec3 p, vec3 n) {
  float jaw = smoothstep(-4.3, -5.2, p.y) * (1.0 - smoothstep(-9.5, -13.0, p.y)) * exp(-p.x * p.x / 14.0) * step(0.0, p.z);
  p.y -= jaw * uMouth;
  return p + n * uBurst * 0.9;
}
float wave(vec3 p) { return pow(max(0.0, sin(p.y * 0.55 + uTime * 4.2)), 12.0) * uWave; }
vec3 tint(vec3 c) { return mix(c, vec3(c.r + c.b * 0.42, c.g * 0.4, c.b * 0.92), uError); } // erro: azul puxado para o violeta
float fade(vec3 p) { return smoothstep(-21.0, -14.0, p.y); }
float crown(vec3 p) { return 1.0 - 0.8 * smoothstep(4.6, 10.6, p.y + max(0.0, -p.z) * 0.25); }
`;

const SKIN_VERT = DEFORM + /* glsl */ `
varying vec3 vN, vV, vP;
void main() {
  vP = position;
  vec4 mv = modelViewMatrix * vec4(deform(position, normal), 1.0);
  vN = normalMatrix * normal; vV = -mv.xyz;
  gl_Position = projectionMatrix * mv;
}`;
const SKIN_FRAG = DEFORM + /* glsl */ `
uniform vec3 uEyeR, uEyeL; uniform float uBlink, uLook;
varying vec3 vN, vV, vP;
void main() {
  vec3 n = normalize(vN), v = normalize(vV);
  float ndv = max(0.0, dot(n, v)), rim = pow(1.0 - ndv, 2.6);
  float key = max(0.0, dot(n, normalize(vec3(-0.25, 0.55, 0.8))));
  vec3 col = vec3(0.006, 0.022, 0.075) + vec3(0.012, 0.085, 0.30) * pow(key, 3.0) + vec3(0.02, 0.36, 0.95) * rim * 0.75;
  col += vec3(0.0, 0.5, 0.9) * wave(vP) * 0.28;
  if (vP.z > 1.0) for (int i = 0; i < 2; i++) {
    vec3 e = i == 0 ? uEyeR : uEyeL;
    vec2 d = vP.xy - e.xy;
    float open = 0.50 * uBlink * max(0.0, 1.0 - pow(d.x / 1.42, 2.0));
    float inside = smoothstep(open, open - 0.09, abs(d.y - 0.02));
    float r = length(d - vec2(uLook, 0.05));
    vec3 eye = vec3(0.012, 0.075, 0.23);
    float iris = smoothstep(0.60, 0.53, r), spokes = 0.82 + 0.18 * sin(atan(d.y, d.x - uLook) * 22.0);
    eye = mix(eye, mix(vec3(0.0, 0.85, 1.0), vec3(0.02, 0.28, 0.85), smoothstep(0.2, 0.58, r)) * spokes, iris);
    eye *= 1.0 - 0.85 * smoothstep(0.23, 0.18, r);
    eye += vec3(0.0, 0.5, 0.8) * smoothstep(0.07, 0.0, abs(r - 0.57)) + vec3(0.9, 1.0, 1.0) * smoothstep(0.12, 0.04, length(d - vec2(uLook + 0.18, 0.2)));
    col = mix(col, eye, inside);
    col *= 1.0 - 0.55 * smoothstep(0.16, 0.0, abs(d.y - 0.02 - open - 0.06)) * step(abs(d.x), 1.45); // cílios
    col += vec3(0.0, 0.3, 0.75) * exp(-dot(d, d) * 0.75) * 0.55 * uBlink;
    col += vec3(0.1, 0.55, 0.9) * smoothstep(0.07, 0.0, abs(d.y - 0.02 - open)) * step(abs(d.x), 1.4) * 0.8;
  }
  if (vP.z > 1.5) {
    float ax = abs(vP.x);
    // sobrancelhas: arco escuro com um fio de luz por cima
    float by = 4.72 - 0.085 * pow(ax - 3.2, 2.0) + 0.12 * step(3.2, ax) * (ax - 3.2) * 0.3;
    float taper = smoothstep(1.0, 1.6, ax) * smoothstep(5.8, 4.2, ax);
    col *= 1.0 - 0.7 * taper * smoothstep(0.34, 0.1, abs(vP.y - by));
    col += vec3(0.0, 0.16, 0.45) * taper * smoothstep(0.14, 0.0, abs(vP.y - by - 0.38));
    // lábios: volume azul, com a linha da boca escura
    float w = max(0.0, 1.0 - pow(vP.x / 2.3, 2.0));
    float line = -4.4 - 0.08 * w + uMouth * -0.2;
    float up = smoothstep(0.0, 0.12, vP.y - line) * smoothstep(0.0, 0.14, line + 0.98 * w * (1.0 - 0.14 * exp(-vP.x * vP.x * 9.0)) - vP.y);
    float low = smoothstep(0.0, 0.12, line - vP.y) * smoothstep(0.0, 0.2, vP.y - line + 0.95 * w);
    col += vec3(0.008, 0.06, 0.22) * (up * 0.6 + low);
    col += vec3(0.0, 0.3, 0.6) * low * exp(-pow((vP.y - line + 0.45) / 0.16, 2.0) - vP.x * vP.x * 2.0);
    col *= 1.0 - 0.6 * w * smoothstep(0.12, 0.0, abs(vP.y - line));
  }
  gl_FragColor = vec4(tint(col) * uIntensity, fade(vP) * crown(vP));
}`;

const DOT_VERT = DEFORM + /* glsl */ `
attribute float aSize, aSeed, aBright, aKind;
uniform float uPixel, uSwirl, uPulse, uBoost;
varying float vA; varying vec3 vC;
void main() {
  vec3 p = position, n = normal;
  float t = uTime, s = aSeed * 6.2831;
  if (aKind > 1.5) {            // partículas que se desprendem das bordas
    float life = fract(aSeed * 7.0 + t * (0.05 + aSeed * 0.05));
    p += n * life * (2.0 + aSeed * 6.0) + vec3(0.0, life * life * 2.0, 0.0);
    float a = uSwirl * t * (0.35 + aSeed * 0.4);
    p.xz = mat2(cos(a), -sin(a), sin(a), cos(a)) * p.xz;
  } else {
    float amp = 0.05 + uSwirl * 0.22;
    p += vec3(sin(t * 1.3 + s), cos(t * 1.1 + s * 2.0), sin(t * 0.9 + s * 3.0)) * amp * (aKind > 0.5 ? 0.3 : 1.0);
  }
  vec4 mv = modelViewMatrix * vec4(deform(p, n), 1.0);
  float ndv = abs(dot(normalize(normalMatrix * n), normalize(-mv.xyz)));
  float rim = pow(1.0 - ndv, 2.2);
  float tw = 0.75 + 0.25 * sin(t * (1.2 + aSeed * 2.0 + uBoost * 3.0) + s);
  float w = wave(position);
  float a = aBright * tw * (aKind > 0.5 && aKind < 1.5 ? 1.45 : 0.42 + 1.9 * rim);
  if (aKind > 1.5) { float life = fract(aSeed * 7.0 + t * (0.05 + aSeed * 0.05)); a = aBright * sin(life * 3.14159) * 0.8; }
  a *= (1.0 + uPulse + uBoost * 0.55 + w * 2.2);
  vA = a * fade(position) * uIntensity;
  vC = tint(mix(vec3(0.03, 0.48, 1.0), vec3(0.0, 0.85, 1.0), clamp(rim + w + step(0.9, aSeed), 0.0, 1.0)));
  gl_PointSize = aSize * uPixel * (1.0 + w * 0.6) * (150.0 / -mv.z);
  gl_Position = projectionMatrix * mv;
}`;
const DOT_FRAG = /* glsl */ `
uniform float uSoft;
varying float vA; varying vec3 vC;
void main() {
  float r = length(gl_PointCoord - 0.5) * 2.0;
  if (r > 1.0) discard;
  float core = smoothstep(0.55, 0.1, r), halo = pow(1.0 - r, 2.0);
  float a = mix(core + halo * 0.45, halo * 0.5, uSoft);
  gl_FragColor = vec4(mix(vC, vec3(0.85, 0.97, 1.0), core * 0.45 * (1.0 - uSoft)) * a * vA, a * min(1.0, vA));
}`;

const TARGET: Record<AvatarState, { swirl: number; boost: number; wave: number; error: number; pulse: number }> = {
  idle: { swirl: 0, boost: 0, wave: 0, error: 0, pulse: 0.1 },
  thinking: { swirl: 1, boost: 0.8, wave: 0, error: 0, pulse: 0.1 },
  processing: { swirl: 0.25, boost: 0.3, wave: 1, error: 0, pulse: 0 },
  responding: { swirl: 0.05, boost: 0.2, wave: 0, error: 0, pulse: 0 },
  success: { swirl: 0, boost: 0.6, wave: 0, error: 0, pulse: 0.15 },
  error: { swirl: 0, boost: -0.2, wave: 0, error: 0.8, pulse: 0.05 },
};

export interface Avatar { update(o: AvatarOptions): void; dispose(): void }

/** Monta o avatar no canvas. Lança se não houver WebGL (quem chama mostra a imagem estática). */
export function createAvatar(canvas: HTMLCanvasElement, initial: AvatarOptions = {}): Avatar {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: "low-power" });
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace; // as cores dos shaders já são as finais
  let o: Required<Omit<AvatarOptions, "level">> & Pick<AvatarOptions, "level"> = { state: "idle", intensity: 1, speed: 1, quality: "auto", reducedMotion: false, ...initial };
  const weak = (navigator.hardwareConcurrency || 8) <= 4 || ((navigator as { deviceMemory?: number }).deviceMemory ?? 8) <= 4;
  const size = () => ({ w: canvas.clientWidth || 300, h: canvas.clientHeight || 300 });
  let low = o.quality === "low" || (o.quality === "auto" && (weak || size().h < 220));

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(24, 1, 10, 300);
  const head = new THREE.Group();
  scene.add(head);
  const face = faceVertices();
  const uniforms = {
    uTime: { value: 0 }, uMouth: { value: 0 }, uBurst: { value: 0 }, uWave: { value: 0 }, uError: { value: 0 },
    uIntensity: { value: 1 }, uPixel: { value: 1 }, uSwirl: { value: 0 }, uPulse: { value: 0 }, uBoost: { value: 0 }, uBlink: { value: 1 }, uLook: { value: 0 },
    uSoft: { value: 0 }, uEyeR: { value: new THREE.Vector3(...eyeCenter(face, RIGHT_EYE)) }, uEyeL: { value: new THREE.Vector3(...eyeCenter(face, LEFT_EYE)) },
  };
  const trash: { dispose(): void }[] = [renderer];

  const surfaces: Mesh[] = [subdivide(subdivide(headMesh())), subdivide(bodyMesh())];
  const normals = surfaces.map(vertexNormals);
  const skin = new THREE.ShaderMaterial({ uniforms, vertexShader: SKIN_VERT, fragmentShader: SKIN_FRAG, transparent: true, depthWrite: true, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 8 });
  trash.push(skin);
  surfaces.forEach((m, i) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(m.v.flat(), 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(normals[i]!.flat(), 3));
    g.setIndex(m.t.flat());
    const mesh = new THREE.Mesh(g, skin);
    mesh.renderOrder = i ? 0 : 1;
    head.add(mesh);
    trash.push(g);
  });

  const dotMaterial = (soft: number) => {
    const m = new THREE.ShaderMaterial({ uniforms: { ...uniforms, uSoft: { value: soft } }, vertexShader: DOT_VERT, fragmentShader: DOT_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, premultipliedAlpha: true });
    trash.push(m);
    return m;
  };
  const sharp = dotMaterial(0), glow = dotMaterial(1);
  const rnd = random();
  interface Cloud { position: number[]; normal: number[]; size: number[]; seed: number[]; bright: number[]; kind: number[] }
  const cloud = (): Cloud => ({ position: [], normal: [], size: [], seed: [], bright: [], kind: [] });
  const push = (c: Cloud, p: ArrayLike<number>, n: ArrayLike<number>, size: number, bright: number, kind: number) => {
    c.position.push(p[0]!, p[1]!, p[2]!); c.normal.push(n[0]!, n[1]!, n[2]!); c.size.push(size); c.bright.push(bright); c.kind.push(kind); c.seed.push(rnd());
  };
  const points = (c: Cloud, material: THREE.ShaderMaterial) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(c.position, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(c.normal, 3));
    for (const [name, data] of [["aSize", c.size], ["aSeed", c.seed], ["aBright", c.bright], ["aKind", c.kind]] as const) g.setAttribute(name, new THREE.Float32BufferAttribute(data, 1));
    const pts = new THREE.Points(g, material);
    pts.frustumCulled = false; pts.renderOrder = 2;
    head.add(pts);
    trash.push(g);
  };
  const main = cloud(), halo = cloud();
  const build = () => {
    const k = low ? 0.38 : 1;
    surfaces.forEach((m, i) => {
      const s = sampleSurface(m, normals[i]!, Math.round((i ? 8000 : 20000) * k), rnd);
      for (let n = 0; n < s.position.length / 3; n++) {
        const r = rnd();
        push(main, s.position.subarray(n * 3), s.normal.subarray(n * 3), 0.9 + r ** 6 * 3.4, 0.3 + rnd() ** 2 * 0.9, 0);
        if (r > 0.992) push(halo, s.position.subarray(n * 3), s.normal.subarray(n * 3), 11, 0.35, 0);
      }
    });
    // Feições: pontos finos acompanhando pálpebras, lábios, nariz e mandíbula (sem linhas).
    const faceNormals = vertexNormals(headMesh());
    for (const [ids, closed, strength] of FEATURES) {
      const ring = closed ? [...ids, ids[0]!] : ids;
      const curve = new THREE.CatmullRomCurve3(ring.map((i) => new THREE.Vector3(...face[i]!)));
      const steps = Math.round(curve.getLength() * (low ? 7 : 13));
      for (let s = 0; s <= steps; s++) {
        const u = s / steps, p = curve.getPointAt(u), n = faceNormals[ids[Math.min(ids.length - 1, Math.round(u * (ids.length - 1)))]!]!;
        const taper = closed ? 1 : 0.35 + 0.65 * Math.sin(Math.PI * u);
        push(main, [p.x + (rnd() - 0.5) * 0.07, p.y + (rnd() - 0.5) * 0.07, p.z + 0.12], n, 1 + rnd() ** 4 * 2, strength * taper * (0.55 + rnd() * 0.5), 1);
      }
    }
    // Orelhas, só sugeridas por partículas.
    for (const side of [-1, 1]) for (let s = 0; s < (low ? 90 : 230); s++) {
      const a = rnd() * Math.PI * 2, r = 0.55 + 0.45 * Math.sqrt(rnd());
      push(main, [side * (7.75 + 1.35 * r * Math.max(0, -Math.cos(a) * 0.5 + 0.55)), 0.6 + Math.sin(a) * 2.5 * r, -3.4 + Math.cos(a) * 1.3 * r], [side * 0.9, 0, 0.3], 1.2 + rnd() ** 5 * 2.8, 0.7 + rnd() * 0.6, 1);
    }
    // Desprendimento: nasce no topo, nas laterais e nos ombros.
    surfaces.forEach((m, i) => {
      const s = sampleSurface(m, normals[i]!, Math.round(2600 * k), rnd);
      for (let n = 0; n < s.position.length / 3; n++) {
        const nx = s.normal[n * 3]!, ny = s.normal[n * 3 + 1]!, nz = s.normal[n * 3 + 2]!;
        if ((Math.abs(nz) > 0.45 && ny < 0.55) || (i === 0 && ny < -0.3)) continue;
        push(main, s.position.subarray(n * 3), [nx, ny, nz], 1 + rnd() ** 7 * 5, 0.4 + rnd() * 0.6, 2);
      }
    });
  };
  build();
  for (const c of [eyeCenter(face, RIGHT_EYE), eyeCenter(face, LEFT_EYE)]) push(halo, [c[0], c[1], c[2] + 0.6], [0, 0, 1], 34, 0.2, 1);
  points(main, sharp);
  points(halo, glow);

  // Conexões ocasionais: nós em volta da cabeça que se ligam e desligam.
  const nodes: Vec[] = Array.from({ length: low ? 46 : 90 }, () => {
    const a = rnd() * Math.PI * 2, y = -3 + rnd() ** 0.7 * 16, r = (y > 7 ? 4.5 : 8.6) + rnd() * 5.5;
    return [Math.cos(a) * r, y, y > 3 ? -6 - Math.abs(Math.sin(a)) * 3 : -3 + Math.sin(a) * r * 0.55];
  });
  const nodeCloud = cloud();
  for (const p of nodes) push(nodeCloud, p, [0, 0, 1], 2 + rnd() ** 3 * 6, 2.2, 1);
  points(nodeCloud, sharp);
  const pairs = nodes.flatMap((a, i) => nodes.slice(i + 1).map((b, j) => ({ i, j: i + 1 + j, d: Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) })))
    .filter((p) => p.d < 5.6);
  const lineData = new Float32Array(pairs.length * 6), lineColor = new Float32Array(pairs.length * 6);
  pairs.forEach((p, k) => lineData.set([...nodes[p.i]!, ...nodes[p.j]!], k * 6));
  const lineGeo = new THREE.BufferGeometry();
  lineGeo.setAttribute("position", new THREE.BufferAttribute(lineData, 3));
  lineGeo.setAttribute("color", new THREE.BufferAttribute(lineColor, 3).setUsage(THREE.DynamicDrawUsage));
  const lineMat = new THREE.ShaderMaterial({
    vertexShader: "attribute vec3 color; varying vec3 vC; void main() { vC = color; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader: "varying vec3 vC; void main() { gl_FragColor = vec4(vC, max(vC.r, max(vC.g, vC.b))); }",
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, premultipliedAlpha: true,
  });
  head.add(new THREE.LineSegments(lineGeo, lineMat));
  trash.push(lineGeo, lineMat);
  const phase = pairs.map(() => rnd());

  let raf = 0, last = 0, time = 0, visible = true, lost = false, successAt = -10, slow = 0, count = 0;
  const pointer = { x: 0, y: 0 };
  const onPointer = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    pointer.x = Math.max(-1, Math.min(1, (e.clientX - (r.left + r.width / 2)) / (innerWidth / 2)));
    pointer.y = Math.max(-1, Math.min(1, (e.clientY - (r.top + r.height / 2)) / (innerHeight / 2)));
    if (o.reducedMotion) pointer.x = pointer.y = 0;
  };

  const resize = () => {
    const { w, h } = size(), dpr = Math.min(window.devicePixelRatio || 1, low ? 1 : 1.75);
    renderer.setPixelRatio(dpr); renderer.setSize(w, h, false);
    camera.aspect = w / h;
    // Enquadra cabeça e ombros em qualquer proporção.
    const tan = Math.tan((camera.fov * Math.PI) / 360);
    const dist = Math.max(32 / 2 / tan, 30 / 2 / tan / camera.aspect);
    camera.position.set(0, -2.8, dist); camera.lookAt(0, -2.8, 0); camera.updateProjectionMatrix();
    uniforms.uPixel.value = dpr * Math.max(0.5, Math.min(1.6, (h * Math.min(1, camera.aspect)) / 640)) * (low ? 1.5 : 1);
    frame(0);
  };

  const ease = (u: { value: number }, to: number, dt: number) => { u.value += (to - u.value) * (dt ? Math.min(1, dt * 3.5) : 1); };
  function frame(dt: number) {
    if (lost) return;
    const still = o.reducedMotion;
    time += dt * o.speed;
    const t = still ? 2 : time, S = TARGET[o.state];
    uniforms.uTime.value = t;
    ease(uniforms.uSwirl, still ? 0 : S.swirl, dt); ease(uniforms.uBoost, S.boost, dt); ease(uniforms.uWave, still ? 0 : S.wave, dt); ease(uniforms.uError, S.error, dt);
    const voice = o.state === "responding" && !still ? Math.max(0, Math.min(1, o.level?.() ?? Math.abs(Math.sin(t * 7.5) * Math.sin(t * 2.9)))) : 0;
    uniforms.uMouth.value += (voice * 0.75 - uniforms.uMouth.value) * Math.min(1, dt * 18);
    uniforms.uPulse.value = still ? 0 : S.pulse * Math.sin(t * 1.7) + voice * 0.45;
    const burst = still ? 1 : (time - successAt) / 1.3;
    uniforms.uBurst.value = burst >= 0 && burst < 1 ? Math.sin(Math.PI * burst) * 0.55 : 0;
    uniforms.uIntensity.value = o.intensity * (1 + uniforms.uBurst.value * 0.5);
    uniforms.uBlink.value = !still && t % 4.7 < 0.13 ? 0.12 : 1;
    uniforms.uLook.value = o.state === "thinking" && !still ? Math.sin(t * 1.9) * 0.14 : pointer.x * 0.1;
    const k = dt ? Math.min(1, dt * 2.5) : 1;
    head.rotation.y += ((still ? 0 : pointer.x * 0.16 + Math.sin(t * 0.35) * 0.05) - head.rotation.y) * k;
    head.rotation.x += ((still ? 0 : pointer.y * 0.07) - head.rotation.x) * k;
    head.position.y = still ? 0 : Math.sin(t * 0.8) * 0.12;
    for (let i = 0; i < pairs.length; i++) {
      const a = Math.pow(Math.max(0, Math.sin(t * (0.25 + phase[i]! * 0.5) + phase[i]! * 40)), 3) * 0.55 * o.intensity * (1 + uniforms.uBoost.value);
      for (const v of [i * 6, i * 6 + 3]) { lineColor[v] = 0.02 * a + uniforms.uError.value * a * 0.4; lineColor[v + 1] = 0.45 * a * (1 - uniforms.uError.value * 0.6); lineColor[v + 2] = a; }
    }
    lineGeo.attributes.color!.needsUpdate = true;
    renderer.render(scene, camera);
  }

  const loop = (now: number) => {
    raf = requestAnimationFrame(loop);
    const gap = now - last, min = low || o.state === "idle" ? 32 : 15; // parado em repouso roda a 30 qps
    if (gap < min) return;
    last = now;
    frame(Math.min(0.05, gap / 1000));
    // Máquina que não acompanha: baixa a resolução.
    if (o.quality === "auto" && !low && count < 120) { slow += gap > 45 ? 1 : 0; if (++count === 120 && slow > 40) { low = true; resize(); } }
  };
  const run = () => {
    cancelAnimationFrame(raf); raf = 0;
    if (!visible || document.hidden || lost) return;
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
      if (next.state === "success" && o.state !== "success") successAt = time;
      o = { ...o, ...next };
      if (o.reducedMotion) frame(0);
      run();
    },
    dispose() {
      cancelAnimationFrame(raf); ro.disconnect(); io.disconnect();
      canvas.removeEventListener("webglcontextlost", onLost); canvas.removeEventListener("webglcontextrestored", onRestored);
      document.removeEventListener("visibilitychange", run); window.removeEventListener("pointermove", onPointer);
      trash.forEach((x) => x.dispose());
    },
  };
}
