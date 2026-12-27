/** Shaders dos temas "aurora" e "pulso". Unidades: p = distância ao centro em raios do desenho. */
export const VERT = `#version 300 es
void main() { gl_Position = vec4(float((gl_VertexID << 1) & 2) * 2.0 - 1.0, float(gl_VertexID & 2) * 2.0 - 1.0, 0.0, 1.0); }`;

const HEAD = `#version 300 es
precision highp float;
uniform vec2 uCenter;
uniform float uRadius, uTime, uFlow, uPhase, uLevel, uLow, uMid, uHigh, uCore, uBright, uRipple, uWaves, uConverge, uScan, uLinks, uAlert;
out vec4 color;
#define TAU 6.28318530718
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p) { float v = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { v += a * noise(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p; a *= 0.5; } return v; }
mat2 turn(float a) { return mat2(cos(a), -sin(a), sin(a), cos(a)); }
float ring(float d, float r, float w) { float x = (d - r) / w; return exp(-x * x); }
// erro: tudo mais fraco e sem cor; fim: vinheta e granulado contra faixas no degradê
void finish(vec3 col) {
  col = mix(col, vec3(dot(col, vec3(0.299, 0.587, 0.114))) * 0.75, uAlert * 0.85);
  col = col / (1.0 + col * 0.35) * 1.18;
  color = vec4(col + (hash(gl_FragCoord.xy) - 0.5) / 255.0, 1.0);
}`;

export const AURORA_FRAG = `${HEAD}
void main() {
  vec2 p = (gl_FragCoord.xy - uCenter) / uRadius;
  float d = length(p), a = atan(p.y, p.x);
  vec3 violet = vec3(0.32, 0.18, 0.92), teal = vec3(0.05, 0.85, 0.66), ice = vec3(0.75, 1.0, 0.95), pink = vec3(0.75, 0.25, 0.85);
  vec3 col = vec3(0.008, 0.012, 0.035) + vec3(0.01, 0.03, 0.06) * exp(-d * d * 0.12);

  // cortinas de aurora atravessando o palco
  for (int i = 0; i < 3; i++) {
    float k = float(i);
    float y = -0.35 + 0.42 * k + 0.55 * (fbm(vec2(p.x * 0.45 + uFlow * 0.07 + k * 7.0, k)) - 0.5);
    float curtain = exp(-abs(p.y - y) * (3.2 - uLevel)) * (0.45 + 0.55 * noise(vec2(p.x * 7.0 + k * 3.0, uFlow * 0.25)));
    col += mix(teal, violet, k / 2.0) * curtain * 0.14 * uBright * smoothstep(0.7, 1.9, d);
  }

  // a esfera de plasma: respira, incha com a voz e ondula na borda
  float breathe = 1.0 + 0.025 * sin(uTime * 1.1) + uLevel * 0.13;
  float wobble = (fbm(vec2(a * 2.0 + uFlow * 0.2, uTime * 0.25)) - 0.5) * (0.07 + 0.2 * uMid);
  float r = d / (breathe + wobble);
  if (r < 1.0) {
    float z = sqrt(1.0 - r * r);
    vec2 q = p / (breathe + wobble) / (0.55 + z * 0.75);
    q = turn(uFlow * 0.14 + uConverge * (1.0 - r) * 2.6) * q;
    vec2 warp = vec2(fbm(q * 1.7 + vec2(uTime * 0.12, 0.0)), fbm(q * 1.7 + vec2(4.2, -uTime * 0.1)));
    float n = fbm(q * 2.3 + warp * (2.0 + uLow * 1.6) + uPhase * 0.05);
    vec3 plasma = mix(vec3(0.02, 0.02, 0.12), violet, smoothstep(0.2, 0.55, n));
    plasma = mix(plasma, teal, smoothstep(0.45, 0.72, n));
    plasma = mix(plasma, pink, smoothstep(0.55, 0.8, warp.x) * 0.55);
    plasma += ice * pow(smoothstep(0.6, 0.9, n), 2.0) * (0.6 + uHigh * 1.5);
    plasma += ice * exp(-r * r * 9.0) * (uCore - 0.3) * 0.75;
    plasma += teal * ring(fract(q.y * 1.1 - uTime * 0.6), 0.5, 0.05) * uScan * 0.55;
    plasma *= 0.45 + 0.75 * z;
    plasma += mix(teal, violet, 0.5 + 0.5 * sin(a + uFlow * 0.3)) * pow(1.0 - z, 3.0) * 1.3;
    col = mix(col, plasma * uBright, smoothstep(1.0, 0.985, r));
  }
  col += mix(violet, teal, 0.5 + 0.5 * sin(a - uFlow * 0.4)) * exp(-max(r - 1.0, 0.0) * 4.5) * step(1.0, r) * (0.42 + uLevel * 0.5) * uBright;

  // ouvindo: anéis chegando; falando: ondas saindo
  col += teal * ring(fract(r * 1.6 + uTime * 0.55), 0.5, 0.06) * uRipple * smoothstep(1.0, 1.1, r) * smoothstep(2.1, 1.1, r) * (0.2 + uLevel);
  col += ice * ring(fract(r * 1.4 - uPhase * 0.16), 0.5, 0.05) * uWaves * smoothstep(1.0, 1.1, r) * smoothstep(2.4, 1.1, r) * (0.14 + uLevel * 0.8);
  // executando: arcos que circulam com pontos de luz
  for (int i = 0; i < 2; i++) {
    float k = float(i), s = fract(a / TAU * (2.0 + k) - uFlow * (0.22 - 0.4 * k));
    col += mix(teal, ice, k) * ring(d, 1.3 + 0.2 * k, 0.014) * smoothstep(0.0, 0.55, s) * smoothstep(0.75, 0.55, s) * uLinks * 1.3;
  }
  finish(col);
}`;

export const PULSE_FRAG = `${HEAD}
void main() {
  vec2 p = (gl_FragCoord.xy - uCenter) / uRadius;
  float d = length(p), a = atan(p.y, p.x), u = abs(a / TAU * 2.0); // espelhado, sem emenda
  vec3 cyan = vec3(0.1, 0.72, 1.0), magenta = vec3(0.85, 0.22, 1.0), deep = vec3(0.04, 0.12, 0.55), ice = vec3(0.85, 0.96, 1.0);
  vec3 col = vec3(0.008, 0.01, 0.03) + deep * 0.12 * exp(-d * d * 0.25);

  // ondas sonoras atravessando o palco por trás do anel
  for (int i = 0; i < 5; i++) {
    float k = float(i);
    float band = i < 2 ? uLow : i < 4 ? uMid : uHigh;
    float amp = 0.05 + band * 0.75 + 0.02 * sin(uTime * 0.7 + k);
    float wave = sin(p.x * (1.7 + k * 0.55) - uPhase * (0.45 + k * 0.08) + k * 1.9) * sin(p.x * 0.8 + uTime * 0.4 + k);
    float y = wave * amp * exp(-p.x * p.x * 0.09);
    col += mix(cyan, magenta, k / 4.0) * (0.0045 / (abs(p.y - y) + 0.006)) * (0.22 + band * 0.5) * uBright * smoothstep(0.55, 1.05, d);
  }

  // anel de espectro: 72 barras
  float n = 36.0, id = floor(u * n), cell = fract(u * n) - 0.5;
  float x = id / n;
  float band = mix(mix(uLow, uMid, smoothstep(0.1, 0.5, x)), uHigh, smoothstep(0.55, 0.95, x));
  float idle = 0.05 + 0.04 * sin(uTime * 1.6 + id * 0.55);
  float len = idle + band * (0.25 + 0.75 * noise(vec2(id * 0.7, uPhase * 1.4))) * 0.62
    + uScan * 0.22 * pow(0.5 + 0.5 * cos(a - uFlow * 2.2), 12.0);
  float bar = smoothstep(0.34, 0.2, abs(cell)) * smoothstep(1.02, 1.05, d) * smoothstep(1.06 + len + 0.02, 1.06 + len - 0.01, d);
  col += mix(cyan, magenta, x) * bar * (0.55 + band) * uBright * 1.3;

  // disco central
  float core = 1.0 + uLevel * 0.1 + 0.02 * sin(uTime * 1.3);
  col += mix(cyan, magenta, 0.5 + 0.5 * sin(a + uFlow * 0.6)) * ring(d, 0.94 * core, 0.018) * (0.9 + uLevel) * uBright;
  col += cyan * ring(d, 0.94 * core, 0.11) * 0.22 * uBright;
  if (d < 0.9 * core) {
    float swirl = fbm(turn(uFlow * 0.25 + uConverge * (1.0 - d) * 3.0) * p * 2.6 + uTime * 0.08);
    col += mix(deep, magenta, smoothstep(0.45, 0.8, swirl)) * swirl * 0.55 * uBright * smoothstep(0.9 * core, 0.2, d);
    col += ice * exp(-d * d * 14.0) * (uCore - 0.3) * (0.7 + uLevel * 1.4);
    // fio de áudio no meio
    float line = sin(p.x * 11.0 - uPhase * 2.0) * sin(p.x * 4.0 + uTime) * (0.015 + uLevel * 0.3) * exp(-p.x * p.x * 5.0);
    col += ice * (0.004 / (abs(p.y - line) + 0.007)) * smoothstep(0.82, 0.4, abs(p.x)) * 0.55 * uBright;
  }
  // ouvindo: anéis entrando; falando: ondas saindo; executando: segmentos girando
  col += cyan * ring(fract(d * 1.5 + uTime * 0.6), 0.5, 0.05) * uRipple * smoothstep(1.1, 1.25, d) * smoothstep(2.3, 1.3, d) * (0.18 + uLevel * 0.9);
  col += magenta * ring(fract(d * 1.3 - uPhase * 0.17), 0.5, 0.045) * uWaves * smoothstep(1.3, 1.5, d) * smoothstep(2.6, 1.4, d) * (0.1 + uLevel * 0.6);
  for (int i = 0; i < 2; i++) {
    float k = float(i), s = fract(a / TAU * (6.0 + 4.0 * k) + uFlow * (0.35 - 0.6 * k));
    col += mix(ice, cyan, k) * ring(d, 0.74 + 0.95 * k, 0.014) * step(s, 0.55) * uLinks;
  }
  finish(col);
}`;
