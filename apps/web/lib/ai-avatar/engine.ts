import * as THREE from "three";
import { EYES, frameFor, IMAGE, MOUTH, ORBITS } from "./framing.ts";

export type AvatarState = "idle" | "listening" | "thinking" | "processing" | "responding" | "success" | "error";
export interface AvatarOptions {
  state?: AvatarState;
  /** Brilho geral, 0.3 a 1.8. 1 = idêntico à referência. */
  intensity?: number;
  /** Velocidade das animações, 0 a 2. */
  speed?: number;
  /** Volume da voz/resposta (0 a 1), para sincronizar a fala. Sem ele, o ritmo é simulado. */
  level?: () => number;
  quality?: "auto" | "high" | "low";
  reducedMotion?: boolean;
  /** Pasta com avatar.webp e depth.png. */
  assets?: { image: string; depth: string };
}
export interface Avatar { update(o: AvatarOptions): void; dispose(): void }

/** Profundidade do relevo, em pixels da imagem. */
const RELIEF = 190;
/** Quanto a mandíbula desce com a boca toda aberta, em pixels da imagem. */
const JAW = 24;

const COMMON = /* glsl */ `
uniform float uTime, uWave, uError, uIntensity, uBurst, uBoost, uMouth;
uniform sampler2D uDepth;
const vec2 SIZE = vec2(${IMAGE.w}.0, ${IMAGE.h}.0);
vec3 tint(vec3 c) { return mix(c, vec3(c.r + c.b * 0.38, c.g * 0.45, c.b * 0.9), uError); }
float wave(vec2 px) { return pow(max(0.0, sin(px.y * 0.021 + uTime * 4.0)), 14.0) * uWave; }
// Coordenada da imagem (pixels, y para baixo) para o mundo (y para cima), com o relevo.
vec3 world(vec2 px, float lift) {
  float d = texture2D(uDepth, vec2(px.x / SIZE.x, 1.0 - px.y / SIZE.y)).r;
  return vec3(px.x - SIZE.x * 0.5, SIZE.y * 0.5 - px.y, (d - 0.45) * ${RELIEF}.0 + lift);
}
`;

const FACE_VERT = COMMON + /* glsl */ `
varying vec2 vPx; varying float vD;
void main() {
  vPx = vec2(uv.x, 1.0 - uv.y) * SIZE;
  vec3 p = world(vPx, 0.0);
  vD = texture2D(uDepth, uv).r;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;
const FACE_FRAG = COMMON + /* glsl */ `
uniform sampler2D uMap; uniform float uBlink; uniform vec2 uGaze;
uniform vec4 uEye[2]; uniform vec2 uLid[2];
varying vec2 vPx; varying float vD;
vec3 pick(vec2 px) { return texture2D(uMap, vec2(px.x / SIZE.x, 1.0 - px.y / SIZE.y)).rgb; }
void main() {
  vec2 q = vPx;
  float dark = 0.0, lid = 0.0, shade = 1.0; vec2 skin = q;
  for (int i = 0; i < 2; i++) {
    vec2 c = uEye[i].xy; float half_ = uEye[i].z;
    // o olhar acompanha o ponteiro: só a íris se desloca, por baixo das pálpebras
    float iris = smoothstep(21.0, 12.0, length(vPx - c));
    q -= uGaze * iris;
    float u = (vPx.x - c.x) / half_;
    if (abs(u) < 1.0 && uBlink > 0.001) {
      float arc = 1.0 - u * u;
      float top = c.y - uLid[i].x * arc - 2.0, bottom = c.y + uLid[i].y * arc + 2.0;
      float edge = mix(top, bottom, uBlink);
      if (vPx.y > top - 2.0 && vPx.y < edge) {
        // a pálpebra usa a pele de baixo do olho (mesmo tom), mais escura junto à dobra e com volume no meio
        float k = clamp((vPx.y - top) / max(1.0, edge - top), 0.0, 1.0);
        skin = vec2(vPx.x, c.y + 40.0 + k * 16.0);
        shade = 0.5 + 0.5 * sin(k * 2.6) * arc;
        lid = smoothstep(0.0, 0.35, arc) * smoothstep(top - 2.0, top + 4.0, vPx.y);
      }
      dark = max(dark, smoothstep(3.5, 0.5, abs(vPx.y - edge)) * arc * step(0.05, uBlink));
    }
  }
  // boca: a mandíbula desce e o lábio de cima sobe um pouco; a abertura tem forma de lente, escura por dentro
  float m = exp(-pow((vPx.x - ${MOUTH.x}.0) / ${Math.round(MOUTH.half * 0.75)}.0, 2.0));
  float gap = uMouth * ${JAW}.0 * m * m;
  float lower = smoothstep(${MOUTH.y - 1}.0, ${MOUTH.y + 1}.0, vPx.y);
  float down = gap * lower * (1.0 - smoothstep(${MOUTH.y + 45}.0, ${MOUTH.y + 120}.0, vPx.y));
  float up = gap * 0.28 * (1.0 - lower) * smoothstep(${MOUTH.y - 48}.0, ${MOUTH.y - 6}.0, vPx.y);
  q.y += up - down;
  if (down > 0.0 && q.y < ${MOUTH.y}.0) { dark = max(dark, 0.85 * smoothstep(0.0, 5.0, ${MOUTH.y}.0 - q.y)); q.y = ${MOUTH.y}.0; }
  // azul da pele em volta, com o granulado da própria imagem (só o brilho dela, para não mudar de cor)
  float grain = dot(pick(skin), vec3(0.2, 0.5, 0.3));
  vec3 flesh = vec3(0.012, 0.15, 0.45) * (0.45 + min(grain, 0.6) * 1.3) * shade;
  vec3 col = mix(pick(q), flesh, lid) * (1.0 - dark * 0.7);
  float body = smoothstep(0.12, 0.4, vD);
  col *= 1.0 + (uBoost * 0.22 + uBurst * 0.6) * body + wave(vPx) * 1.1 * body;
  col += vec3(0.0, 0.25, 0.55) * wave(vPx) * body * 0.22;
  // bordas se dissolvem no fundo da plataforma
  vec2 e = min(vPx, SIZE - vPx);
  float a = smoothstep(0.0, 130.0, e.x) * smoothstep(0.0, 60.0, e.y);
  col = tint(col) * uIntensity;
  gl_FragColor = vec4(col * a, a);
}`;

const DOT_VERT = COMMON + /* glsl */ `
attribute vec3 color; attribute float aSize, aSeed, aKind;
uniform float uPixel, uSwirl; uniform vec2 uPointer;
varying vec3 vC; varying float vA;
void main() {
  float t = uTime, s = aSeed * 6.2831;
  vec2 px = position.xy;
  float a;
  if (aKind < 0.5) {           // pele: cintila e flutua sem sair do lugar
    float amp = 1.6 + uSwirl * 9.0;
    px += vec2(cos(t * (0.7 + aSeed) + s), sin(t * (0.9 + aSeed * 0.7) + s)) * amp;
    a = pow(0.5 + 0.5 * sin(t * (0.8 + aSeed * 2.2 + uBoost * 3.0) + s * 3.0), 3.0) * (0.55 + uBoost * 0.5);
  } else {                     // soltas em volta do rosto
    float life = fract(aSeed * 9.0 + t * (0.025 + aSeed * 0.03));
    vec2 from = px - vec2(${MOUTH.x}.0, ${MOUTH.y - 170}.0);
    float ang = uSwirl * t * (0.12 + aSeed * 0.18);
    px = vec2(${MOUTH.x}.0, ${MOUTH.y - 170}.0) + mat2(cos(ang), -sin(ang), sin(ang), cos(ang)) * from * (1.0 + life * 0.14) + vec2(0.0, -life * 34.0);
    a = sin(life * 3.14159) * (0.7 + uBoost * 0.4);
  }
  px += normalize(px - vec2(${MOUTH.x}.0, ${MOUTH.y - 150}.0)) * uBurst * 34.0;
  // o ponteiro afasta e acende o que está perto
  vec2 away = px - uPointer;
  float near = exp(-dot(away, away) / 5200.0);
  px += normalize(away + 0.001) * near * 26.0;
  a *= 1.0 + near * 2.2 + wave(px) * 2.0;
  vA = a * uIntensity;
  vC = tint(color);
  vec4 mv = modelViewMatrix * vec4(world(px, aKind < 0.5 ? 6.0 : 20.0 + aSeed * 60.0), 1.0);
  gl_PointSize = aSize * uPixel;
  gl_Position = projectionMatrix * mv;
}`;
const DOT_FRAG = /* glsl */ `
varying vec3 vC; varying float vA;
void main() {
  float r = length(gl_PointCoord - 0.5) * 2.0;
  if (r > 1.0) discard;
  float a = (smoothstep(0.5, 0.05, r) + pow(1.0 - r, 2.0) * 0.5) * vA;
  gl_FragColor = vec4(vC * a, min(a, 1.0) * 0.6);
}`;

const TARGET: Record<AvatarState, { swirl: number; boost: number; wave: number; error: number }> = {
  idle: { swirl: 0, boost: 0, wave: 0, error: 0 },
  listening: { swirl: 0.1, boost: 0.4, wave: 0, error: 0 },
  thinking: { swirl: 1, boost: 0.75, wave: 0, error: 0 },
  processing: { swirl: 0.25, boost: 0.25, wave: 1, error: 0 },
  responding: { swirl: 0.05, boost: 0.15, wave: 0, error: 0 },
  success: { swirl: 0, boost: 0.45, wave: 0, error: 0 },
  error: { swirl: 0, boost: -0.15, wave: 0, error: 0.75 },
};

const load = (src: string) => new Promise<HTMLImageElement>((ok, fail) => {
  const img = new Image();
  img.onload = () => ok(img);
  img.onerror = () => fail(new Error(`avatar: não carregou ${src}`));
  img.src = src;
});

/**
 * Monta o avatar no canvas: a imagem de referência vira uma superfície 3D (relevo pelo mapa de profundidade)
 * e as partículas nascem dos próprios pontos de luz dela. Rejeita sem WebGL (quem chama mantém a imagem estática).
 */
export async function createAvatar(canvas: HTMLCanvasElement, initial: AvatarOptions = {}): Promise<Avatar> {
  let o = { state: "idle" as AvatarState, intensity: 1, speed: 1, quality: "auto" as const, reducedMotion: false,
    assets: { image: "/ai-avatar/avatar.webp", depth: "/ai-avatar/depth.png" }, ...initial };
  const [image, depth] = await Promise.all([load(o.assets.image), load(o.assets.depth)]);
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: false, powerPreference: "low-power" });
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace; // as cores já são as finais
  const weak = (navigator.hardwareConcurrency || 8) <= 4 || ((navigator as { deviceMemory?: number }).deviceMemory ?? 8) <= 4;
  let low = o.quality === "low" || (o.quality === "auto" && (weak || (canvas.clientHeight || 300) < 220));

  const trash: { dispose(): void }[] = [renderer];
  const texture = (img: HTMLImageElement) => {
    const t = new THREE.Texture(img);
    t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.needsUpdate = true;
    trash.push(t);
    return t;
  };
  const uniforms = {
    uMap: { value: texture(image) }, uDepth: { value: texture(depth) },
    uTime: { value: 0 }, uWave: { value: 0 }, uError: { value: 0 }, uIntensity: { value: 1 }, uBurst: { value: 0 }, uBoost: { value: 0 },
    uMouth: { value: 0 }, uBlink: { value: 0 }, uSwirl: { value: 0 }, uPixel: { value: 1 },
    uGaze: { value: new THREE.Vector2() }, uPointer: { value: new THREE.Vector2(-9999, -9999) },
    uEye: { value: EYES.map((e) => new THREE.Vector4(e.x, e.y, e.half, 0)) }, uLid: { value: EYES.map((e) => new THREE.Vector2(e.up, e.down)) },
  };
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(20, 1, 100, 20000);
  const rig = new THREE.Group();
  scene.add(rig);
  const blending = { transparent: true, depthWrite: false, depthTest: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor } as const;

  const plane = new THREE.PlaneGeometry(IMAGE.w, IMAGE.h, 220, 124);
  const faceMat = new THREE.ShaderMaterial({ uniforms, vertexShader: FACE_VERT, fragmentShader: FACE_FRAG, ...blending, blendDst: THREE.OneMinusSrcAlphaFactor });
  const surface = new THREE.Mesh(plane, faceMat);
  surface.frustumCulled = false;
  rig.add(surface);
  trash.push(plane, faceMat);

  // Partículas: sorteadas entre os pontos claros da própria imagem, com a mesma cor.
  const read = document.createElement("canvas");
  read.width = IMAGE.w; read.height = IMAGE.h;
  const ctx = read.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(image, 0, 0, IMAGE.w, IMAGE.h);
  const pixels = ctx.getImageData(0, 0, IMAGE.w, IMAGE.h).data;
  let seed = 11;
  const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
  const data = { position: [] as number[], color: [] as number[], size: [] as number[], seed: [] as number[], kind: [] as number[] };
  const add = (x: number, y: number, size: number, kind: number) => {
    const i = ((y | 0) * IMAGE.w + (x | 0)) * 4;
    const c = [pixels[i]! / 255, pixels[i + 1]! / 255, pixels[i + 2]! / 255];
    data.position.push(x, y, 0);
    data.color.push(Math.max(c[0]!, 0.02), Math.max(c[1]!, 0.35), Math.max(c[2]!, 0.85));
    data.size.push(size); data.seed.push(rnd()); data.kind.push(kind);
  };
  const total = low ? 2600 : 8000;
  for (let n = 0, tries = 0; n < total && tries < total * 60; tries++) {
    const x = rnd() * IMAGE.w, y = rnd() * IMAGE.h, i = ((y | 0) * IMAGE.w + (x | 0)) * 4;
    const light = (pixels[i + 1]! * 0.6 + pixels[i + 2]! * 0.4) / 255;
    // poupa olhos e boca, para as partículas não mancharem as feições
    const feature = EYES.some((e) => Math.hypot(x - e.x, (y - e.y) * 1.8) < 66) || Math.hypot(x - MOUTH.x, (y - MOUTH.y) * 1.8) < 100;
    if (feature || light < 0.22 || rnd() > light ** 2.2) continue;
    add(x, y, 4 + rnd() ** 5 * 9, 0); n++;
  }
  for (let n = 0; n < (low ? 130 : 420); n++) {
    const a = rnd() * Math.PI * 2, r = 250 + rnd() * 330;
    const x = MOUTH.x + Math.cos(a) * r * 1.15, y = MOUTH.y - 170 + Math.sin(a) * r * 0.85;
    if (x > 0 && x < IMAGE.w && y > 0 && y < IMAGE.h) add(x, y, 3 + rnd() ** 4 * 14, 1);
  }
  const dots = new THREE.BufferGeometry();
  dots.setAttribute("position", new THREE.Float32BufferAttribute(data.position, 3));
  dots.setAttribute("color", new THREE.Float32BufferAttribute(data.color, 3));
  dots.setAttribute("aSize", new THREE.Float32BufferAttribute(data.size, 1));
  dots.setAttribute("aSeed", new THREE.Float32BufferAttribute(data.seed, 1));
  dots.setAttribute("aKind", new THREE.Float32BufferAttribute(data.kind, 1));
  const dotMat = new THREE.ShaderMaterial({ uniforms, vertexShader: DOT_VERT, fragmentShader: DOT_FRAG, ...blending, blendDst: THREE.OneFactor });
  const cloud = new THREE.Points(dots, dotMat);
  cloud.frustumCulled = false; cloud.renderOrder = 1;
  rig.add(cloud);
  trash.push(dots, dotMat);

  // Um ponto de luz discreto percorre cada arco orbital.
  const orbits = ORBITS.map((points) => new THREE.CatmullRomCurve3(points.map(([x, y]) => new THREE.Vector3(x - IMAGE.w / 2, IMAGE.h / 2 - y, 0))));
  const dot = document.createElement("canvas");
  dot.width = dot.height = 64;
  const g = dot.getContext("2d")!, grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, "rgba(225,248,255,1)"); grad.addColorStop(0.2, "rgba(0,190,255,.75)"); grad.addColorStop(1, "rgba(8,123,255,0)");
  g.fillStyle = grad; g.fillRect(0, 0, 64, 64);
  const dotTexture = new THREE.CanvasTexture(dot);
  trash.push(dotTexture);
  const glints = orbits.map((curve) => {
    const material = new THREE.SpriteMaterial({ map: dotTexture, transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending });
    const sprite = new THREE.Sprite(material);
    sprite.renderOrder = 2;
    rig.add(sprite);
    trash.push(material);
    return { curve, sprite };
  });

  let raf = 0, last = 0, time = 0, visible = true, lost = false, disposed = false, successAt = -10, slow = 0, count = 0;
  const pointer = { x: 0, y: 0, cx: -1e5, cy: -1e5 };
  const onPointer = (e: PointerEvent) => {
    pointer.cx = e.clientX; pointer.cy = e.clientY;
    const r = canvas.getBoundingClientRect();
    pointer.x = Math.max(-1, Math.min(1, (e.clientX - (r.left + r.width / 2)) / (innerWidth / 2)));
    pointer.y = Math.max(-1, Math.min(1, (e.clientY - (r.top + r.height / 2)) / (innerHeight / 2)));
  };
  let view = frameFor(1, 1);
  const resize = () => {
    const w = canvas.clientWidth || 300, h = canvas.clientHeight || 300, dpr = Math.min(window.devicePixelRatio || 1, low ? 1 : 1.75);
    renderer.setPixelRatio(dpr); renderer.setSize(w, h, false);
    view = frameFor(w, h);
    camera.aspect = w / h;
    const x = view.cx - IMAGE.w / 2, y = IMAGE.h / 2 - view.cy;
    camera.position.set(x, y, view.h / 2 / Math.tan((camera.fov * Math.PI) / 360));
    camera.lookAt(x, y, 0); camera.updateProjectionMatrix();
    uniforms.uPixel.value = dpr * Math.max(0.35, h / view.h);
    for (const { sprite } of glints) sprite.scale.setScalar(22);
    frame(0);
  };

  const ease = (u: { value: number }, to: number, dt: number) => { u.value += (to - u.value) * (dt ? Math.min(1, dt * 3.5) : 1); };
  function frame(dt: number) {
    if (lost || disposed) return;
    const still = o.reducedMotion;
    time += dt * o.speed;
    const t = still ? 0 : time, S = TARGET[o.state];
    uniforms.uTime.value = t;
    ease(uniforms.uSwirl, still ? 0 : S.swirl, dt); ease(uniforms.uBoost, S.boost, dt); ease(uniforms.uWave, still ? 0 : S.wave, dt); ease(uniforms.uError, S.error, dt);
    const voice = o.state === "responding" && !still ? Math.max(0, Math.min(1, o.level?.() ?? Math.abs(Math.sin(t * 7.5) * Math.sin(t * 2.9)))) : 0;
    // o volume da fala é baixo na maior parte do tempo: ganho com teto, abre rápido e fecha mais suave
    const mouth = Math.min(1, Math.max(0, voice - 0.03) * 2.1) ** 0.8;
    uniforms.uMouth.value += (mouth - uniforms.uMouth.value) * Math.min(1, dt * (mouth > uniforms.uMouth.value ? 24 : 13));
    const burst = (time - successAt) / 1.4;
    uniforms.uBurst.value = !still && burst >= 0 && burst < 1 ? Math.sin(Math.PI * burst) * 0.6 : 0;
    const breath = still ? 0 : Math.sin(t * 1.5) * 0.025 + voice * 0.12;
    const heard = o.state === "listening" && !still ? Math.max(0, Math.min(1, o.level?.() ?? 0)) : 0;
    uniforms.uIntensity.value = o.intensity * (1 + breath + heard * 0.3);
    // piscar rápido a cada ~5 s
    const blink = still ? 1 : (t % 5.3) / 0.2;
    uniforms.uBlink.value = blink < 1 ? Math.sin(Math.PI * blink) : 0;
    const k = dt ? Math.min(1, dt * 2.5) : 1;
    const gx = still ? 0 : o.state === "thinking" ? Math.sin(t * 1.7) * 3.5 : pointer.x * 4;
    const gy = still ? 0 : o.state === "thinking" ? -2 : pointer.y * 2;
    uniforms.uGaze.value.x += (gx - uniforms.uGaze.value.x) * k;
    uniforms.uGaze.value.y += (gy - uniforms.uGaze.value.y) * k;
    // Giro pequeno: o suficiente para dar volume sem distorcer o rosto.
    rig.rotation.y += ((still ? 0 : pointer.x * 0.085 + Math.sin(t * 0.33) * 0.022) - rig.rotation.y) * k;
    rig.rotation.x += ((still ? 0 : pointer.y * 0.04) - rig.rotation.x) * k;
    rig.position.y = still ? 0 : Math.sin(t * 0.75) * 3;
    const r = canvas.getBoundingClientRect();
    if (still || !r.width) uniforms.uPointer.value.set(-9999, -9999);
    else uniforms.uPointer.value.set(view.cx + ((pointer.cx - r.left) / r.width - 0.5) * view.w, view.cy + ((pointer.cy - r.top) / r.height - 0.5) * view.h);
    glints.forEach(({ curve, sprite }, i) => {
      const u = (t * (0.045 + i * 0.006) * (1 + uniforms.uSwirl.value * 2.5) + i * 0.37) % 1;
      sprite.position.copy(curve.getPointAt(u)).setZ(30);
      sprite.material.opacity = still ? 0 : Math.sin(Math.PI * u) * Math.min(1, 0.75 + uniforms.uBoost.value) * o.intensity;
    });
    renderer.render(scene, camera);
  }

  const loop = (now: number) => {
    raf = requestAnimationFrame(loop);
    const gap = now - last;
    if (gap < (low ? 32 : 15)) return;
    last = now;
    frame(Math.min(0.05, gap / 1000));
    if (o.quality === "auto" && !low && count < 120) { slow += gap > 45 ? 1 : 0; if (++count === 120 && slow > 40) { low = true; resize(); } }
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
      if (next.state === "success" && o.state !== "success") successAt = time;
      o = { ...o, ...next, assets: o.assets };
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
