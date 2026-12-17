"use client";

/**
 * AXION login scene: smoked-glass spheres, metal cubes and pyramids linked by
 * glowing orange beams, with particles. Follows the pointer with 3D parallax,
 * pulls particles toward the cursor, drifts on its own when there is no mouse,
 * and stays still under prefers-reduced-motion.
 *
 * Built imperatively inside R3F (one group, objects created once in useMemo)
 * so the per-frame work is a single useFrame with no React re-renders.
 */

import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import * as THREE from "three";

type Pointer = { tx: number; ty: number; nx: number; ny: number; inside: boolean; last: number };

const ORANGE = 0xff6b2c;

const RM_QUERY = "(prefers-reduced-motion: reduce)";
function useReducedMotion() {
  return useSyncExternalStore(
    (cb) => {
      const mq = window.matchMedia(RM_QUERY);
      mq.addEventListener("change", cb);
      return () => mq.removeEventListener("change", cb);
    },
    () => window.matchMedia(RM_QUERY).matches,
    () => false,
  );
}

function radialTexture(stops: [number, string][], size = 128) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d")!;
  const r = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  stops.forEach(([o, col]) => r.addColorStop(o, col));
  g.fillStyle = r;
  g.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Generated studio lighting for reflections: no image files needed. */
function StudioEnvironment() {
  const get = useThree((s) => s.get);
  useEffect(() => {
    const { gl, scene } = get();
    const env = new THREE.Scene();
    env.add(new THREE.Mesh(new THREE.BoxGeometry(30, 30, 30), new THREE.MeshBasicMaterial({ color: 0x060607, side: THREE.BackSide })));
    const panel = (c: number, k: number, p: [number, number, number], w: number, h: number) => {
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(w, h),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(k), side: THREE.DoubleSide }),
      );
      m.position.set(...p);
      m.lookAt(0, 0, 0);
      env.add(m);
    };
    panel(0xffffff, 3.0, [-7, 8, 5], 10, 3);
    panel(0xffffff, 1.2, [6, 6, -6], 6, 2);
    panel(ORANGE, 4.0, [9, -1, 3], 2.5, 9);
    panel(0xff8a3d, 2.0, [-9, -4, -2], 2, 7);
    panel(0xffffff, 0.6, [0, -10, 0], 14, 3);
    const pm = new THREE.PMREMGenerator(gl);
    const rt = pm.fromScene(env, 0.03);
    scene.environment = rt.texture;
    return () => {
      scene.environment = null;
      rt.dispose();
      pm.dispose();
      env.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.geometry.dispose();
          (o.material as THREE.Material).dispose();
        }
      });
    };
  }, [get]);
  return null;
}

const beamVS = /* glsl */ `varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}`;
const beamFS = /* glsl */ `uniform vec3 uC;uniform float uI,uT,uS,uV;varying vec2 vUv;
void main(){float d=abs(vUv.y-.5)*2.;float core=exp(-d*d*90.);float glow=exp(-d*d*7.)*.28;
float ends=smoothstep(0.,.06,vUv.x)*smoothstep(1.,.94,vUv.x);
float p=fract(uT*uV+uS);float pulse=exp(-pow((vUv.x-p)*12.,2.));
float fl=.82+.18*sin(uT*3.1+uS*40.);
float a=(core*(.6+pulse*1.8)+glow*(.55+pulse*1.2))*uI*ends*fl;
vec3 c=mix(uC,vec3(1.,.93,.72),clamp(core*.55+pulse*.5,0.,1.));
gl_FragColor=vec4(c*a,a);}`;

type FrameState = { camera: THREE.Camera; scene: THREE.Scene };

/** Builds the scene graph once and returns it with resize/update/dispose. Plain objects, no React. */
function createNetwork() {
  const glowTex = radialTexture([
    [0, "rgba(255,255,255,1)"],
    [0.2, "rgba(255,200,150,.6)"],
    [0.5, "rgba(255,120,50,.15)"],
    [1, "rgba(255,107,44,0)"],
  ]);
  const dotTex = radialTexture([[0, "rgba(255,255,255,1)"], [0.35, "rgba(255,255,255,.55)"], [1, "rgba(255,255,255,0)"]], 64);

  const glass = new THREE.MeshPhysicalMaterial({ color: 0x121215, metalness: 0.15, roughness: 0.06, clearcoat: 1, clearcoatRoughness: 0.05, transparent: true, opacity: 0.88, envMapIntensity: 1.6 });
  const smoke = new THREE.MeshPhysicalMaterial({ color: 0x1c1c20, metalness: 0.2, roughness: 0.12, clearcoat: 1, transparent: true, opacity: 0.62, envMapIntensity: 1.3, side: THREE.DoubleSide, depthWrite: false });
  const metal = new THREE.MeshStandardMaterial({ color: 0x2a2a2f, metalness: 0.92, roughness: 0.3, envMapIntensity: 1.2 });
  const edgeMat = new THREE.LineBasicMaterial({ color: 0xffa060, transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false });
  const mats = { glass, smoke, metal };

  const world = new THREE.Group();
  const net = new THREE.Group();
  world.add(net);

  const geo = {
    sphere: new THREE.SphereGeometry(0.5, 48, 32),
    cube: new THREE.BoxGeometry(0.85, 0.85, 0.85),
    tetra: new THREE.TetrahedronGeometry(0.62),
    octa: new THREE.OctahedronGeometry(0.55),
  };
  type G = keyof typeof geo;
  type M = keyof typeof mats;
  const layout: [G, number, number, number, number, M][] = [
    ["cube", 0, 0, 0.6, 1.25, "smoke"],
    ["sphere", 2.6, 1.9, -0.6, 1.1, "glass"],
    ["cube", -2.2, 1.6, 0.4, 1.05, "smoke"],
    ["cube", -4.1, 0.1, -0.8, 0.9, "metal"],
    ["tetra", 4.3, 0.2, 0.2, 1.1, "smoke"],
    ["sphere", -1.9, -1.9, 1.2, 1.15, "glass"],
    ["sphere", 3.0, -1.9, 0.9, 1.0, "glass"],
    ["tetra", -2.8, -3.0, -0.4, 0.8, "metal"],
    ["sphere", -0.4, 0.3, -1.8, 0.7, "glass"],
    ["octa", 1.0, -1.2, -1.4, 0.85, "metal"],
    ["cube", 1.9, -1.7, -1.0, 0.75, "smoke"],
    ["sphere", 0.8, 1.1, -2.2, 0.55, "glass"],
    ["octa", -0.6, 2.9, -1.2, 0.6, "smoke"],
  ];
  const rand = mulberry32(7); // deterministic look on every load
  const nodes = layout.map(([g, x, y, z, s, m], i) => {
    const mesh = new THREE.Mesh(geo[g], mats[m]);
    mesh.scale.setScalar(s);
    if (m === "smoke" || g === "cube") mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo[g]), edgeMat));
    net.add(mesh);
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xff7a36, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.55 }));
    halo.scale.setScalar(i ? 0.9 : 1.6);
    net.add(halo);
    return {
      mesh, halo,
      base: new THREE.Vector3(x, y, z), pos: new THREE.Vector3(x, y, z), off: new THREE.Vector3(),
      ph: rand() * 6.28, sp: 0.35 + rand() * 0.35,
      rs: new THREE.Vector3((rand() - 0.5) * 0.4, (rand() - 0.5) * 0.5, (rand() - 0.5) * 0.3),
    };
  });

  const coreGem = new THREE.Mesh(new THREE.OctahedronGeometry(0.28), new THREE.MeshBasicMaterial({ color: 0xffa060 }));
  nodes[0].mesh.add(coreGem);
  const coreGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: ORANGE, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.45 }));
  coreGlow.scale.setScalar(7);
  net.add(coreGlow);

  // edges: 3 nearest neighbours + most nodes to the core
  const pairs = new Set<string>();
  nodes.forEach((n, i) => {
    nodes
      .map((m, j) => [j, n.base.distanceTo(m.base)] as const)
      .filter(([j]) => j !== i)
      .sort((a, b) => a[1] - b[1])
      .slice(0, 3)
      .forEach(([j]) => pairs.add(i < j ? `${i}-${j}` : `${j}-${i}`));
    if (i && rand() < 0.75) pairs.add(`0-${i}`);
  });
  const edges = [...pairs].map((s) => s.split("-").map(Number) as [number, number]);

  const beamGeo = new THREE.PlaneGeometry(1, 1);
  const beams = edges.map(([a, b]) => {
    const base = 0.9 + rand() * 0.7;
    const m = new THREE.ShaderMaterial({
      vertexShader: beamVS, fragmentShader: beamFS,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      uniforms: {
        uC: { value: new THREE.Color(rand() < 0.3 ? 0xffc04a : ORANGE) },
        uI: { value: base }, uT: { value: 0 }, uS: { value: rand() },
        uV: { value: (0.12 + rand() * 0.25) * (rand() < 0.5 ? 1 : -1) },
      },
    });
    const mesh = new THREE.Mesh(beamGeo, m);
    mesh.matrixAutoUpdate = false;
    mesh.frustumCulled = false;
    net.add(mesh);
    return { a, b, mesh, m, base, w: 0.16 + rand() * 0.12 };
  });

  // smoky wisps
  const W = edges.filter((_, i) => i % 2 === 0).slice(0, 12);
  const SEG = 20;
  const wPos = new Float32Array(W.length * SEG * 2 * 3);
  const wGeo = new THREE.BufferGeometry();
  wGeo.setAttribute("position", new THREE.BufferAttribute(wPos, 3));
  const wisps = new THREE.LineSegments(wGeo, new THREE.LineBasicMaterial({ color: 0xd8d8e0, transparent: true, opacity: 0.13, blending: THREE.AdditiveBlending, depthWrite: false }));
  wisps.frustumCulled = false;
  net.add(wisps);

  // floating minis
  const minis = Array.from({ length: 18 }, (_, i) => {
    const g = i % 3 === 0 ? geo.cube : i % 3 === 1 ? geo.sphere : geo.tetra;
    const m = new THREE.Mesh(g, i % 2 ? glass : metal);
    m.scale.setScalar(0.12 + rand() * 0.14);
    const b = new THREE.Vector3((rand() - 0.5) * 11, (rand() - 0.5) * 7, (rand() - 0.5) * 5 - 1);
    m.position.copy(b);
    world.add(m);
    return { m, b, v: new THREE.Vector3(), ph: rand() * 6.28 };
  });

  // particles
  const N = typeof window !== "undefined" && window.innerWidth < 700 ? 520 : 950;
  const pPos = new Float32Array(N * 3), pCol = new Float32Array(N * 3), home = new Float32Array(N * 3), vel = new Float32Array(N * 3), ph = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const r = Math.pow(rand(), 0.6) * 7.5, th = rand() * 6.28, y = (rand() - 0.5) * 8;
    home[i * 3] = Math.cos(th) * r * 1.2;
    home[i * 3 + 1] = y * 0.9;
    home[i * 3 + 2] = Math.sin(th) * r * 0.7 - 1;
    pPos.set([home[i * 3], home[i * 3 + 1], home[i * 3 + 2]], i * 3);
    const w = rand();
    const c = w < 0.12 ? [1, 0.9, 0.75] : w < 0.5 ? [1, 0.55, 0.22] : [1, 0.42, 0.17];
    const k = 0.5 + rand() * 0.6;
    pCol.set([c[0] * k, c[1] * k, c[2] * k], i * 3);
    ph[i] = rand() * 6.28;
  }
  const pGeo = new THREE.BufferGeometry();
  pGeo.setAttribute("position", new THREE.BufferAttribute(pPos, 3));
  pGeo.setAttribute("color", new THREE.BufferAttribute(pCol, 3));
  const dust = new THREE.Points(pGeo, new THREE.PointsMaterial({ size: 0.075, map: dotTex, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true }));
  const dustG = new THREE.Group();
  dustG.add(dust);

  const coreLight = new THREE.PointLight(ORANGE, 40, 14, 2);
  const rim = new THREE.PointLight(0xff9a50, 25, 20, 2);
  rim.position.set(6, -2, 4);

  const dispose = () => {
    Object.values(geo).forEach((g) => g.dispose());
    [glass, smoke, metal, edgeMat, glowTex, dotTex, beamGeo, wGeo, pGeo].forEach((x) => x.dispose());
    beams.forEach((b) => b.m.dispose());
  };

  const T = {
    ray: new THREE.Raycaster(), plane: new THREE.Plane(new THREE.Vector3(0, 0, 1), 0),
    hit: new THREE.Vector3(), hitSm: new THREE.Vector3(), cur: new THREE.Vector3(), camL: new THREE.Vector3(),
    V: new THREE.Vector3(), A: new THREE.Vector3(), B: new THREE.Vector3(), D: new THREE.Vector3(), S: new THREE.Vector3(), Z: new THREE.Vector3(),
    M: new THREE.Matrix4(), scl: new THREE.Vector3(), ndc: new THREE.Vector2(),
    coarse: typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches,
  };
  const st = { x: 0, y: 0, t: 0, attract: 0 };
  const b = { world, net, dustG, nodes, coreGem, coreGlow, beams, W, SEG, wPos, wGeo, minis, N, pPos, home, vel, ph, pGeo, coreLight, rim };

  function resize(cam: THREE.PerspectiveCamera, width: number, height: number) {
    const narrow = width / height < 1.1;
    cam.position.z = narrow ? 17.5 : 15;
    cam.fov = narrow ? 40 : 36;
    cam.updateProjectionMatrix();
    world.position.y = narrow ? 1.7 : 1.05;
  }

  function update(state: FrameState, delta: number, p: Pointer, reduce: boolean) {
    const cam = state.camera as THREE.PerspectiveCamera;
    const dt = Math.min(0.05, delta);
    const k = reduce ? 0 : 1;
    st.t += dt * k;
    const t = st.t, now = performance.now();

    const idle = now - p.last > (T.coarse ? 2500 : 5000);
    let gx = p.tx, gy = p.ty;
    if (idle && !reduce) { gx = Math.sin(t * 0.27) * 0.55; gy = Math.cos(t * 0.19) * 0.35; }
    const ease = 1 - Math.pow(0.001, dt);
    st.x += (gx - st.x) * ease * 0.9;
    st.y += (gy - st.y) * ease * 0.9;
    if (reduce) st.x = st.y = 0;

    b.world.rotation.set(-st.y * 0.18, st.x * 0.32, 0);
    b.world.position.x = st.x * 0.55;
    b.dustG.rotation.set(-st.y * 0.08, st.x * 0.14, 0);
    b.dustG.position.set(st.x * 0.9, st.y * 0.35, 0);
    cam.position.x = -st.x * 0.9;
    cam.position.y = 0.3 - st.y * 0.5;
    cam.lookAt(0, 0, 0);
    b.net.rotation.y = t * 0.05;

    const live = p.inside && now - p.last < 2500 && !reduce;
    st.attract += ((live ? 1 : 0) - st.attract) * ease * 0.6;
    if (live) {
      T.ndc.set(p.nx, p.ny);
      T.ray.setFromCamera(T.ndc, cam);
      if (T.ray.ray.intersectPlane(T.plane, T.hit)) T.hitSm.lerp(T.hit, ease);
    }
    const attract = st.attract;

    state.scene.updateMatrixWorld();
    T.cur.copy(T.hitSm); b.net.worldToLocal(T.cur);

    b.nodes.forEach((n, i) => {
      n.pos.set(
        n.base.x + Math.cos(t * n.sp * 0.7 + n.ph) * 0.18,
        n.base.y + Math.sin(t * n.sp + n.ph) * 0.22,
        n.base.z + Math.sin(t * n.sp * 0.5 + n.ph) * 0.15,
      );
      if (i) {
        T.D.subVectors(T.cur, n.pos);
        const d = T.D.length();
        const pull = attract * Math.max(0, 1 - d / 4.2) * 0.45;
        n.off.lerp(T.D.normalize().multiplyScalar(pull), ease * 0.5);
      }
      n.pos.add(n.off);
      n.mesh.position.copy(n.pos);
      n.halo.position.copy(n.pos);
      n.mesh.rotation.x += n.rs.x * dt * k;
      n.mesh.rotation.y += n.rs.y * dt * k;
      n.mesh.rotation.z += n.rs.z * dt * k;
      n.halo.material.opacity = (i ? 0.35 : 0.6) + attract * 0.15 + 0.08 * Math.sin(t * 2 + n.ph);
    });
    b.coreGem.rotation.y += dt * k * 0.8;
    b.coreGlow.position.copy(b.nodes[0].pos);
    b.coreLight.position.copy(b.nodes[0].pos).applyMatrix4(b.net.matrixWorld);
    b.coreLight.intensity = 36 + Math.sin(t * 1.7) * 5 + attract * 10;

    T.camL.copy(cam.position); b.net.worldToLocal(T.camL);
    b.beams.forEach((bm) => {
      T.A.copy(b.nodes[bm.a].pos); T.B.copy(b.nodes[bm.b].pos);
      T.D.subVectors(T.B, T.A);
      const len = T.D.length();
      T.D.normalize();
      T.V.addVectors(T.A, T.B).multiplyScalar(0.5);
      T.Z.subVectors(T.camL, T.V);
      T.S.crossVectors(T.D, T.Z).normalize();
      T.Z.crossVectors(T.D, T.S);
      T.M.makeBasis(T.D, T.S, T.Z).scale(T.scl.set(len, bm.w, 1)).setPosition(T.V);
      bm.mesh.matrix.copy(T.M);
      bm.mesh.matrixWorldNeedsUpdate = true;
      bm.m.uniforms.uT.value = t;
      bm.m.uniforms.uI.value = bm.base * (1 + attract * 0.5) * (0.75 + 0.25 * Math.sin(t * 0.9 + bm.a));
    });

    let o = 0;
    const w = b.wPos;
    b.W.forEach(([a, c], wi) => {
      const A = b.nodes[a].pos, B = b.nodes[c].pos;
      const cx = (A.x + B.x) / 2 + Math.sin(t * 0.6 + wi) * 0.6;
      const cy = (A.y + B.y) / 2 + Math.cos(t * 0.5 + wi * 1.7) * 0.6;
      const cz = (A.z + B.z) / 2 + Math.sin(t * 0.4 + wi) * 0.4;
      let px = A.x, py = A.y, pz = A.z;
      for (let sI = 1; sI <= b.SEG; sI++) {
        const u = sI / b.SEG, iu = 1 - u;
        const x = iu * iu * A.x + 2 * iu * u * cx + u * u * B.x;
        const y = iu * iu * A.y + 2 * iu * u * cy + u * u * B.y;
        const z = iu * iu * A.z + 2 * iu * u * cz + u * u * B.z;
        w[o++] = px; w[o++] = py; w[o++] = pz; w[o++] = x; w[o++] = y; w[o++] = z;
        px = x; py = y; pz = z;
      }
    });
    b.wGeo.attributes.position.needsUpdate = true;

    T.cur.copy(T.hitSm); b.world.worldToLocal(T.cur);
    b.minis.forEach((m) => {
      const pp = m.m.position;
      T.D.subVectors(T.cur, pp);
      const d = T.D.length();
      if (attract > 0.01 && d < 3.2) {
        const f = attract * (1 - d / 3.2) * 0.9 * dt;
        m.v.addScaledVector(T.D, f);
        m.v.x += -T.D.y * f * 0.7;
        m.v.y += T.D.x * f * 0.7;
      }
      T.V.copy(m.b); T.V.y += Math.sin(t * 0.5 + m.ph) * 0.3;
      m.v.addScaledVector(T.V.sub(pp), 0.6 * dt);
      m.v.multiplyScalar(Math.pow(0.25, dt));
      pp.addScaledVector(m.v, k);
      m.m.rotation.x += dt * k * 0.4;
      m.m.rotation.y += dt * k * 0.3;
    });

    if (!reduce) {
      T.cur.copy(T.hitSm); b.dustG.worldToLocal(T.cur);
      const R2 = 2.6 * 2.6, cx = T.cur.x, cy = T.cur.y, cz = T.cur.z;
      const damp = Math.pow(0.12, dt), spring = 1.4 * dt;
      const { pPos, home, vel, ph, N } = b;
      for (let i = 0; i < N; i++) {
        const j = i * 3;
        const px = pPos[j], py = pPos[j + 1], pz = pPos[j + 2];
        vel[j] += (home[j] + Math.sin(t * 0.2 + ph[i]) * 0.35 - px) * spring;
        vel[j + 1] += (home[j + 1] + Math.cos(t * 0.17 + ph[i]) * 0.3 - py) * spring;
        vel[j + 2] += (home[j + 2] - pz) * spring;
        if (attract > 0.01) {
          const dx = cx - px, dy = cy - py, dz = cz - pz, d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < R2) {
            const f = attract * (1 - d2 / R2) * 4.2 * dt;
            vel[j] += dx * f - dy * f * 0.9;
            vel[j + 1] += dy * f + dx * f * 0.9;
            vel[j + 2] += dz * f * 0.5;
          }
        }
        vel[j] *= damp; vel[j + 1] *= damp; vel[j + 2] *= damp;
        pPos[j] = px + vel[j] * dt * 4;
        pPos[j + 1] = py + vel[j + 1] * dt * 4;
        pPos[j + 2] = pz + vel[j + 2] * dt * 4;
      }
      b.pGeo.attributes.position.needsUpdate = true;
    }
  }

  return { world, net, dustG, nodes, coreGem, coreGlow, beams, W, SEG, wPos, wGeo, minis, N, pPos, home, vel, ph, pGeo, coreLight, rim, dispose, resize, update };
}

function Network({ pointer, reduce }: { pointer: RefObject<Pointer>; reduce: boolean }) {
  const [net] = useState(createNetwork);
  const get = useThree((s) => s.get);
  const width = useThree((s) => s.size.width);
  const height = useThree((s) => s.size.height);
  useEffect(() => net.dispose, [net]);
  useEffect(() => net.resize(get().camera as THREE.PerspectiveCamera, width, height), [net, get, width, height]);
  useFrame((state, delta) => net.update(state, delta, pointer.current!, reduce));

  return (
    <>
      <primitive object={net.world} />
      <primitive object={net.dustG} />
      <primitive object={net.coreLight} />
      <primitive object={net.rim} />
    </>
  );
}

function mulberry32(a: number) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `trackRef` is the element whose box maps the pointer to -1..1 (the left stage). */
export default function LoginScene({ trackRef }: { trackRef: RefObject<HTMLElement | null> }) {
  const reduce = useReducedMotion();
  const pointer = useRef<Pointer>({ tx: 0, ty: 0, nx: 0, ny: 0, inside: false, last: -1e9 });

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const el = trackRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const x = ((e.clientX - r.left) / r.width) * 2 - 1;
      const y = -(((e.clientY - r.top) / r.height) * 2 - 1);
      const p = pointer.current;
      p.tx = Math.max(-1, Math.min(1, x));
      p.ty = Math.max(-1, Math.min(1, y));
      p.nx = x; p.ny = y;
      p.inside = x >= -1 && x <= 1 && y >= -1 && y <= 1;
      p.last = performance.now();
    };
    const out = () => { pointer.current.inside = false; };
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerdown", onMove, { passive: true });
    document.addEventListener("pointerleave", out);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerdown", onMove);
      document.removeEventListener("pointerleave", out);
    };
  }, [trackRef]);

  return (
    <Canvas
      dpr={[1, 2]}
      frameloop={reduce ? "demand" : "always"}
      camera={{ fov: 36, near: 0.1, far: 100, position: [0, 0.3, 15] }}
      gl={{ antialias: true, alpha: true, powerPreference: "high-performance", toneMappingExposure: 1.05 }}
      onCreated={({ scene }) => { scene.fog = new THREE.FogExp2(0x0b0b0d, 0.04); }}
      style={{ position: "absolute", inset: 0 }}
      aria-hidden
    >
      <StudioEnvironment />
      <ambientLight intensity={0.08} />
      <directionalLight intensity={1.2} position={[-5, 6, 6]} />
      <Network pointer={pointer} reduce={reduce} />
    </Canvas>
  );
}
