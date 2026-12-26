/*
 * Shaders do globo holográfico. As cores já são as finais (sem conversão de espaço de cor) e tudo é aditivo:
 * azul profundo, azul elétrico, ciano e um pouco de branco. Nada de tons quentes.
 */
const HEAD = /* glsl */ `
const vec3 DEEP = vec3(0.02, 0.13, 0.55);
const vec3 BLUE = vec3(0.05, 0.42, 1.0);
const vec3 CYAN = vec3(0.14, 0.82, 1.0);
const vec3 WHITE = vec3(0.86, 0.96, 1.0);
float hash(float n) { return fract(sin(n) * 43758.5453); }
`;

export const PLAIN = /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

/** Fundo: azul-marinho quase preto, halo atrás do globo, colunas de luz ao longe e o piso. Desenhado na tela. */
export const SKY_VERT = /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.9999, 1.0); }`;
export const SKY_FRAG = HEAD + /* glsl */ `
uniform vec2 uSize, uCenter, uFloor; uniform float uRadius, uTime, uCore, uLevel, uBase;
varying vec2 vUv;
void main() {
  vec2 px = vUv * uSize, d = (px - uCenter) / uRadius;
  float r = length(d);
  vec3 col = mix(vec3(0.004, 0.010, 0.026), vec3(0.008, 0.022, 0.055), smoothstep(0.0, 1.0, vUv.y));
  col += DEEP * 0.30 * exp(-r * r * 0.42) * (0.55 + 0.45 * uCore + uLevel * 0.35);
  col += DEEP * 0.10 * (exp(-pow((r - 2.05) * 9.0, 2.0)) * 0.55 + exp(-pow((r - 2.75) * 7.0, 2.0)) * 0.3) * smoothstep(-0.9, 0.3, d.y);
  // colunas de luz ao fundo, bem distantes
  float x = vUv.x * uSize.x / uRadius;
  float column = pow(0.5 + 0.5 * sin(x * 4.6), 24.0) * (0.4 + 0.6 * hash(floor(x * 0.73 + 0.3)));
  col += DEEP * 0.16 * column * smoothstep(0.7, 2.6, abs(d.x)) * exp(-pow((d.y + 0.55) * 1.5, 2.0));
  // piso: reflexo da base
  vec2 f = (px - uFloor) / uRadius;
  col += BLUE * 0.13 * uBase * exp(-(f.x * f.x * 0.16 + f.y * f.y * 5.5)) * (0.8 + uLevel * 0.5);
  col += DEEP * 0.12 * uBase * exp(-pow((f.y + 0.05) * 3.0, 2.0)) * exp(-f.x * f.x * 0.04);
  col *= 1.0 - 0.45 * smoothstep(0.45, 0.85, length(vUv - 0.5));
  col += (hash(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) - 0.5) / 255.0;
  gl_FragColor = vec4(col, 1.0);
}`;

/** Continentes e mar: um ponto por amostra, com varredura, ondas de voz e o lado de trás apagado. */
export const DOTS_VERT = HEAD + /* glsl */ `
uniform float uTime, uScale, uSize, uBright, uScan, uWaves, uRipple, uLevel, uMid, uHigh, uPhase, uAlpha;
varying vec3 vColor; varying float vAlpha;
void main() {
  vec3 n = normalize(position);
  float seed = hash(dot(position, vec3(12.99, 78.23, 37.72)));
  // ondas da fala saem da frente do globo; as da escuta são discretas
  vec3 eye = normalize(transpose(mat3(modelMatrix)) * (cameraPosition - modelMatrix[3].xyz));
  float away = acos(clamp(dot(n, eye), -1.0, 1.0));
  float speak = pow(0.5 + 0.5 * sin(away * 9.0 - uPhase), 6.0) * uWaves * (0.18 + uLevel * 1.5 + uMid * 0.6);
  float hear = pow(0.5 + 0.5 * sin(away * 6.0 + uTime * 2.2), 10.0) * uRipple * (0.16 + uLevel * 0.9);
  float scanY = sin(uTime * 1.5);
  float scan = exp(-pow((n.y - scanY) * 11.0, 2.0)) * uScan;
  float twinkle = pow(0.5 + 0.5 * sin(uTime * (0.7 + seed * 2.0) + seed * 40.0), 14.0) * (0.5 + uHigh * 1.6);
  vec3 p = position * (1.0 + speak * 0.028 + hear * 0.012);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  float facing = dot(normalize(normalMatrix * n), normalize(-mv.xyz));
  float front = smoothstep(-0.12, 0.35, facing);
  float rim = pow(1.0 - abs(facing), 3.0);
  vec3 c = mix(BLUE, CYAN, smoothstep(0.35, 1.0, seed * 0.65 + rim * 0.7));
  c = mix(c, WHITE, clamp(twinkle + scan * 0.8 + speak * 0.5 + step(0.975, seed) * 0.6, 0.0, 1.0));
  vColor = c * (uBright * 0.85 + rim * 0.4 + scan * 0.9 + speak * 0.8 + hear + twinkle * 0.5);
  vAlpha = uAlpha * mix(0.14, 1.0, front);
  gl_PointSize = uSize * (0.8 + seed * 0.45 + twinkle * 0.7 + rim * 0.3) * mix(0.75, 1.0, front) * uScale / -mv.z;
  gl_Position = projectionMatrix * mv;
}`;

/** Ponto redondo com miolo claro, usado por todos os conjuntos de partículas. */
export const DOT_FRAG = /* glsl */ `
varying vec3 vColor; varying float vAlpha;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  float a = smoothstep(1.0, 0.15, d);
  if (a * vAlpha < 0.01) discard;
  gl_FragColor = vec4(vColor * (1.0 + 0.25 * smoothstep(0.45, 0.0, d)), a * vAlpha);
}`;

/** Malha de conexões (aT: posição no segmento 0..1; aSeed: qual ligação). */
export const LINKS_VERT = /* glsl */ `
attribute float aT, aSeed; varying float vT, vSeed, vFront;
void main() {
  vT = aT; vSeed = aSeed;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vFront = smoothstep(-0.2, 0.4, dot(normalize(normalMatrix * normalize(position)), normalize(-mv.xyz)));
  gl_Position = projectionMatrix * mv;
}`;
export const LINKS_FRAG = HEAD + /* glsl */ `
uniform float uTime, uBright, uLinks, uLevel; varying float vT, vSeed, vFront;
void main() {
  float pulse = exp(-pow((vT - fract(uTime * (0.22 + hash(vSeed) * 0.3) + hash(vSeed * 3.1))) * 7.0, 2.0));
  float on = step(0.78 - uLinks * 0.6, hash(vSeed * 7.7));
  float a = (0.16 + pulse * on * (0.55 + uLinks * 0.45) + uLevel * 0.12) * mix(0.18, 1.0, vFront) * uBright;
  gl_FragColor = vec4(mix(BLUE, WHITE, pulse * on * 0.8), a);
}`;
/** Arcos de comunicação entre sistemas (só no estado executando). */
export const JUMPS_FRAG = HEAD + /* glsl */ `
uniform float uTime, uLinks; varying float vT, vSeed, vFront;
void main() {
  float head = fract(uTime * (0.45 + hash(vSeed) * 0.35) + hash(vSeed * 5.3)) * 1.5;
  float trail = smoothstep(head - 0.5, head, vT) * step(vT, head);
  float a = (0.10 + trail * 0.95) * uLinks * mix(0.25, 1.0, vFront);
  gl_FragColor = vec4(mix(CYAN, WHITE, trail * trail), a);
}`;

/** Casca de atmosfera: só a borda brilha. */
export const RIM_VERT = /* glsl */ `
varying vec3 vN, vV;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;
export const RIM_FRAG = HEAD + /* glsl */ `
uniform float uBright, uLevel, uPower, uStrength; varying vec3 vN, vV;
void main() {
  float f = pow(1.0 - abs(dot(vN, vV)), uPower);
  gl_FragColor = vec4(mix(BLUE, CYAN, f), f * uStrength * (uBright + uLevel * 0.55));
}`;
export const HALO_FRAG = HEAD + /* glsl */ `
uniform float uBright, uLevel; varying vec3 vN, vV;
void main() {
  // vista por dentro (BackSide): o brilho nasce junto à borda do globo e some para fora
  float f = pow(clamp(-dot(vN, vV), 0.0, 1.0), 3.0);
  gl_FragColor = vec4(BLUE, f * 0.34 * (uBright + uLevel * 0.6));
}`;

/** Núcleo: clarão azul e ciano no centro, sempre virado para a câmera. */
export const CORE_FRAG = HEAD + /* glsl */ `
uniform float uCore, uLevel, uLow, uTime, uHover; varying vec2 vUv;
void main() {
  vec2 p = (vUv - 0.5) * 2.0;
  float r = length(p);
  float beat = 1.0 + 0.07 * sin(uTime * 2.1) + uLow * 0.45 + uLevel * 0.35;
  float heart = exp(-r * r * 90.0 / beat);
  float glow = exp(-r * r * 8.0 / beat);
  float ray = pow(0.5 + 0.5 * sin(atan(p.y, p.x) * 7.0 + uTime * 0.5), 8.0) * exp(-r * r * 9.0) * 0.25;
  vec3 col = DEEP * glow * 0.65 + BLUE * glow * glow * 0.3 + CYAN * (heart * 0.4 + ray * 0.6) + WHITE * heart * heart * 0.35;
  gl_FragColor = vec4(col * (uCore + uHover * 0.15) * smoothstep(1.0, 0.7, r), 1.0);
}`;

/** Ondas de energia que saem do globo (planos virados para a câmera). */
export const WAVE_FRAG = HEAD + /* glsl */ `
uniform float uWaves, uRipple, uLevel, uPhase, uTime; varying vec2 vUv;
void main() {
  float r = length(vUv - 0.5) * 2.0 * 1.9; // em raios do globo
  float a = 0.0;
  for (float i = 0.0; i < 3.0; i++) {
    float s = fract(uPhase / 6.2831 * 0.5 + i / 3.0);
    a += exp(-pow((r - (1.02 + s * 0.8)) * 26.0, 2.0)) * (1.0 - s) * uWaves * (0.07 + uLevel * 0.55);
    float h = fract(uTime * 0.22 + i / 3.0);
    a += exp(-pow((r - (1.02 + h * 0.55)) * 34.0, 2.0)) * (1.0 - h) * uRipple * (0.07 + uLevel * 0.4);
  }
  gl_FragColor = vec4(CYAN, a);
}`;

/** Aro (torus) com luz correndo: órbitas e anéis da base. */
export const FLOW_FRAG = HEAD + /* glsl */ `
uniform float uTime, uBright, uSeed, uStrength, uLevel; varying vec2 vUv;
void main() {
  float a = vUv.x * 6.2831;
  float flow = 0.35 + 0.65 * pow(0.5 + 0.5 * sin(a - uTime + uSeed), 3.0) + 0.7 * pow(0.5 + 0.5 * sin(a * 2.0 - uTime * 1.7 + uSeed * 2.0), 20.0);
  vec3 col = mix(BLUE, CYAN, clamp(flow - 0.35, 0.0, 1.0));
  col = mix(col, WHITE, clamp(flow - 1.05, 0.0, 1.0));
  gl_FragColor = vec4(col, flow * uStrength * (uBright + uLevel * 0.35));
}`;

/** Pontos de luz que percorrem as órbitas, com cauda. A posição sai do ângulo, sem trabalho na CPU. */
export const COMET_VERT = HEAD + /* glsl */ `
attribute float aTail, aAt;
uniform float uTime, uScale, uBright; uniform vec2 uRadii;
varying vec3 vColor; varying float vAlpha;
void main() {
  float a = aAt + uTime - aTail * 0.42;
  vec4 mv = modelViewMatrix * vec4(cos(a) * uRadii.x, 0.0, sin(a) * uRadii.y, 1.0);
  float head = pow(1.0 - aTail, 2.0);
  vColor = mix(BLUE, WHITE, head) * (1.0 + head * 1.4);
  vAlpha = head * uBright * 0.9;
  gl_PointSize = (0.01 + 0.04 * head) * uScale / -mv.z;
  gl_Position = projectionMatrix * mv;
}`;

/** Partículas suspensas no ambiente e as que convergem para o núcleo ao processar. */
export const DUST_VERT = HEAD + /* glsl */ `
attribute float aSeed; uniform float uTime, uScale, uBright; varying vec3 vColor; varying float vAlpha;
void main() {
  vec3 p = position;
  p.y += mod(uTime * (0.02 + aSeed * 0.035) + aSeed * 4.0, 4.0) - 2.0;
  p.x += sin(uTime * 0.17 + aSeed * 31.0) * 0.14;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vColor = mix(BLUE, WHITE, step(0.93, aSeed));
  vAlpha = (0.25 + 0.55 * pow(0.5 + 0.5 * sin(uTime * (0.6 + aSeed) + aSeed * 50.0), 3.0)) * uBright * smoothstep(2.0, 1.2, abs(p.y));
  gl_PointSize = (0.012 + aSeed * aSeed * 0.028) * uScale / -mv.z;
  gl_Position = projectionMatrix * mv;
}`;
export const CONVERGE_VERT = HEAD + /* glsl */ `
attribute float aSeed; uniform float uTime, uScale, uConverge; varying vec3 vColor; varying float vAlpha;
void main() {
  float s = fract(uTime * (0.28 + aSeed * 0.3) + aSeed * 9.0);
  float r = mix(1.95, 0.12, s * s);
  float twist = s * 1.3, c = cos(twist), n = sin(twist);
  vec3 p = vec3(position.x * c - position.z * n, position.y, position.x * n + position.z * c) * r;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vColor = mix(CYAN, WHITE, s);
  vAlpha = smoothstep(0.0, 0.25, s) * smoothstep(1.0, 0.82, s) * uConverge;
  gl_PointSize = (0.018 + aSeed * 0.022) * uScale / -mv.z;
  gl_Position = projectionMatrix * mv;
}`;

/** Disco da base: anéis concêntricos, marcas girando e pulsos de energia. */
export const DISC_FRAG = HEAD + /* glsl */ `
uniform float uTime, uBright, uLevel, uCore; varying vec2 vUv;
void main() {
  vec2 p = (vUv - 0.5) * 2.0;
  float r = length(p), a = atan(p.y, p.x);
  float rings = 0.0;
  rings += exp(-pow((r - 0.24) * 70.0, 2.0)) * 1.2;
  rings += exp(-pow((r - 0.40) * 120.0, 2.0)) * 0.7;
  rings += exp(-pow((r - 0.62) * 140.0, 2.0)) * 0.55;
  rings += exp(-pow((r - 0.97) * 110.0, 2.0)) * 0.45;
  float ticks = step(0.55, fract((a + uTime * 0.12) * 15.28)) * smoothstep(0.012, 0.0, abs(r - 0.50) - 0.014);
  float dashes = step(0.35, fract((a - uTime * 0.07) * 3.82)) * smoothstep(0.008, 0.0, abs(r - 0.80) - 0.006);
  float s = fract(uTime * 0.32), pulse = exp(-pow((r - s) * 22.0, 2.0)) * (1.0 - s);
  float center = exp(-r * r * 26.0) * (0.7 + 0.3 * uCore + uLevel * 0.6);
  vec3 col = DEEP * 0.28 * smoothstep(1.0, 0.1, r) + BLUE * (rings + ticks * 0.7 + dashes * 0.6 + pulse * (0.55 + uLevel)) + CYAN * (center + rings * 0.35) + WHITE * pow(center, 3.0) * 0.6;
  gl_FragColor = vec4(col * uBright * 0.72 * smoothstep(1.0, 0.96, r), 1.0);
}`;

/** Cone de projeção da base até o globo. */
export const CONE_FRAG = HEAD + /* glsl */ `
uniform float uTime, uBright, uLevel; varying vec2 vUv;
void main() {
  float a = vUv.x * 6.2831;
  float streak = 0.45 + 0.35 * sin(a * 23.0 + uTime * 0.7) * sin(a * 9.0 - uTime * 0.45) + 0.2 * sin(a * 41.0 - uTime);
  float rise = 0.75 + 0.25 * sin((vUv.y * 3.0 - uTime * 0.8) * 6.2831);
  float fade = pow(1.0 - vUv.y, 1.5) * smoothstep(0.0, 0.04, vUv.y) + 0.12 * (1.0 - vUv.y);
  gl_FragColor = vec4(mix(BLUE, CYAN, 1.0 - vUv.y), max(0.0, streak) * rise * fade * 0.26 * (uBright + uLevel * 0.7));
}`;
export const BEAM_FRAG = HEAD + /* glsl */ `
uniform float uBright, uLevel, uTime; varying vec2 vUv;
void main() {
  float x = (vUv.x - 0.5) * 2.0;
  float a = (exp(-x * x * 260.0) * 0.8 + exp(-x * x * 14.0) * 0.16) * smoothstep(1.0, 0.45, vUv.y) * (0.85 + 0.15 * sin(uTime * 5.0 - vUv.y * 30.0));
  gl_FragColor = vec4(mix(CYAN, WHITE, exp(-x * x * 260.0)), a * (uBright * 0.8 + uLevel * 0.6));
}`;
