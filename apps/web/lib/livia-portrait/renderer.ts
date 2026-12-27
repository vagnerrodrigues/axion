/**
 * Anima o retrato num único shader: para cada pixel da tela calcula de onde ele vem na foto (cabeça,
 * pálpebras, olhar, sobrancelhas, sorriso e boca). Nada é redesenhado: os traços são sempre os da imagem.
 */
import { IMAGE, type Framing, type Pose } from "./motion";

const VERTEX = `attribute vec2 a; void main() { gl_Position = vec4(a, 0.0, 1.0); }`;

// Curvas medidas na imagem (pálpebras e linha dos lábios): y = c0 + c1 t + ... com t = (x - meio) / 100.
const FRAGMENT = `
precision highp float;
uniform sampler2D uTex;
uniform vec3 uView;   // escala (px do canvas por px da imagem) e origem
uniform float uHeight, uTime, uBlink, uBreath, uSmile, uBrow, uHolo;
uniform vec2 uGaze, uMouth;
uniform vec3 uHead;

const vec2 SIZE = vec2(${IMAGE.width}.0, ${IMAGE.height}.0);
const float PI = 3.14159265;

float curve(float x, float mid, float c0, float c1, float c2, float c3, float c4) {
  float t = (x - mid) / 100.0;
  return c0 + t * (c1 + t * (c2 + t * (c3 + t * c4)));
}
float spot(vec2 d, vec2 r) { d /= r; return exp(-dot(d, d)); }

// devolve o y de origem de um olho; a borda da pálpebra desce com os cílios
float lid(inout vec2 q, float x0, float x1, float yu, float yl) {
  if (q.x <= x0 || q.x >= x1) return q.y;
  float gap = max(yl - yu, 0.0);
  float edge = yu + uBlink * (gap + 1.0);
  float top = yu - 22.0;
  // olhar: desloca só o que está dentro do olho aberto
  float inside = smoothstep(0.0, 4.0, q.y - max(edge, yu)) * smoothstep(0.0, 4.0, yl - q.y)
    * smoothstep(0.0, 9.0, q.x - x0) * smoothstep(0.0, 9.0, x1 - q.x);
  q -= uGaze * inside;
  if (uBlink <= 0.0 || q.y < top) return q.y;
  if (q.y < edge - 5.0) return mix(top, yu - 5.0, (q.y - top) / (edge - 5.0 - top));
  float moved = q.y - (edge - yu);
  return mix(moved, q.y, smoothstep(edge + 0.5, edge + 2.5, q.y));
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, uHeight - gl_FragCoord.y);
  p = (p - uView.yz) / uView.x;
  float px = 1.0 / uView.x;

  // cabeça (com o cabelo) gira pouco em volta do pescoço; o tronco só respira
  float head = 1.0 - smoothstep(520.0, 760.0, p.y);
  vec2 pivot = vec2(470.0, 560.0);
  float angle = (0.0436 + uHead.z) * head; // 0.0436: endireita a inclinação da foto
  vec2 d = p - uHead.xy * head - pivot;
  vec2 q = pivot + vec2(cos(angle) * d.x + sin(angle) * d.y, -sin(angle) * d.x + cos(angle) * d.y);
  q.y += uBreath * (1.0 - smoothstep(600.0, 900.0, q.y));

  // sorriso e sobrancelhas
  q.y += uSmile * 3.2 * (spot(q - vec2(412.0, 450.0), vec2(17.0, 15.0)) + spot(q - vec2(527.0, 446.0), vec2(17.0, 15.0)));
  q.y += uBrow * (spot(q - vec2(372.0, 264.0), vec2(48.0, 15.0)) + spot(q - vec2(550.0, 256.0), vec2(48.0, 15.0)));

  // olhos
  q.y = lid(q, 366.3, 424.9,
    curve(q.x, 392.63, 303.056, 8.298, 113.62, -129.195, 573.986),
    curve(q.x, 394.63, 322.106, -9.616, -33.45, 244.077, -406.836));
  q.y = lid(q, 499.1, 560.9,
    curve(q.x, 532.25, 297.391, -12.465, 119.311, 34.142, 277.751),
    curve(q.x, 530.59, 316.261, 0.809, -19.482, -196.529, -346.168));

  // boca: o lábio de baixo e o queixo descem; entre os lábios aparece o interior
  float cx = 469.5;
  q.x = cx + (q.x - cx) / (1.0 + uMouth.y * spot(q - vec2(cx, 458.0), vec2(62.0, 34.0)));
  float u = (q.x - cx) / 50.0;
  float open = uMouth.x * pow(max(1.0 - u * u, 0.0), 0.75);
  float cavity = 0.0;
  vec3 inner = vec3(0.0);
  if (uMouth.x > 0.05) {
    float line = curve(clamp(q.x, 416.8, 522.3), 467.8, 458.709, -4.424, -35.572, 3.418, 29.477);
    float top = line - open * 0.12, bottom = line + open * 0.88;
    cavity = smoothstep(-px, px, q.y - top) * smoothstep(-px, px, bottom - q.y) * smoothstep(0.0, 1.5, open);
    float depth = clamp((q.y - top) / max(open, 1.0), 0.0, 1.0);
    float teeth = (1.0 - smoothstep(min(5.0, open * 0.4) - 1.5, min(5.0, open * 0.4) + 2.0, q.y - top))
      * (1.0 - smoothstep(0.45, 0.8, abs(u))) * smoothstep(4.0, 8.0, open);
    inner = mix(vec3(0.20, 0.06, 0.07), vec3(0.42, 0.17, 0.18), smoothstep(0.55, 1.0, depth));
    inner = mix(inner, vec3(0.68, 0.61, 0.59) * (1.0 - 0.45 * u * u), teeth);
    float below = 1.0 - smoothstep(bottom + 14.0, 600.0, q.y);
    if (q.y >= bottom) q.y -= open * 0.88 * below;
    else if (q.y <= top) q.y += open * 0.12 * (1.0 - smoothstep(0.0, 20.0, top - q.y));
    else q.y = line; // coordenada contínua: sem degrau na borda do lábio
  }

  vec2 uv = q / SIZE;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0) { gl_FragColor = vec4(0.0); return; }
  vec4 c = texture2D(uTex, vec2(uv.x, min(uv.y, 0.999)));
  c.rgb = mix(c.rgb, inner * c.a, cavity);

  // luz do anel na silhueta e, processando, uma varredura holográfica
  float around = min(min(texture2D(uTex, uv + vec2(7.0, 0.0) / SIZE).a, texture2D(uTex, uv - vec2(7.0, 0.0) / SIZE).a),
    texture2D(uTex, uv - vec2(0.0, 7.0) / SIZE).a);
  c.rgb += vec3(0.02, 0.28, 0.85) * max(c.a - around, 0.0) * (0.22 + 0.4 * uHolo);
  float sweep = exp(-pow((q.y - mod(uTime * 260.0, 1400.0) + 200.0) / 70.0, 2.0));
  float lines = 0.75 + 0.25 * sin(q.y * 1.3);
  c.rgb += vec3(0.02, 0.16, 0.42) * sweep * lines * uHolo * c.a;

  gl_FragColor = c * (1.0 - smoothstep(905.0, 941.0, p.y));
}`;

export interface Portrait {
  draw(pose: Pose, view: Framing, width: number, height: number, time: number): void;
  dispose(): void;
}

/** Lança se não houver WebGL ou se a imagem falhar; quem chama mostra o retrato parado. */
export async function createPortrait(canvas: HTMLCanvasElement, src: string): Promise<Portrait> {
  const image = new Image();
  image.src = src;
  await image.decode();
  const options = { alpha: true, premultipliedAlpha: true, antialias: false };
  const gl2 = canvas.getContext("webgl2", options) as WebGL2RenderingContext | null;
  const gl = (gl2 ?? canvas.getContext("webgl", options)) as WebGLRenderingContext | null;
  if (!gl) throw new Error("webgl");

  const program = gl.createProgram()!;
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "shader");
  gl.useProgram(program);

  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const a = gl.getAttribLocation(program, "a");
  gl.enableVertexAttribArray(a);
  gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);

  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  // mipmap de imagem não quadrada em potência de 2 só existe no WebGL 2
  if (gl2) gl2.generateMipmap(gl2.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl2 ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);

  const at = (name: string) => gl.getUniformLocation(program, name);
  const u = {
    view: at("uView"), height: at("uHeight"), time: at("uTime"), blink: at("uBlink"), breath: at("uBreath"),
    smile: at("uSmile"), brow: at("uBrow"), holo: at("uHolo"), gaze: at("uGaze"), mouth: at("uMouth"), head: at("uHead"),
  };

  return {
    draw(pose, view, width, height, time) {
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.round(width * ratio), h = Math.round(height * ratio);
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      gl.viewport(0, 0, w, h);
      gl.uniform3f(u.view, view.scale * ratio, view.x * ratio, view.y * ratio);
      gl.uniform1f(u.height, h);
      gl.uniform1f(u.time, time);
      gl.uniform1f(u.blink, pose.blink);
      gl.uniform1f(u.breath, pose.breath);
      gl.uniform1f(u.smile, pose.smile);
      gl.uniform1f(u.brow, pose.brow);
      gl.uniform1f(u.holo, pose.holo);
      gl.uniform2f(u.gaze, pose.gazeX, pose.gazeY);
      gl.uniform2f(u.mouth, pose.open, pose.wide);
      gl.uniform3f(u.head, pose.headX, pose.headY, pose.tilt);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    dispose() {
      gl.deleteTexture(texture);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    },
  };
}
