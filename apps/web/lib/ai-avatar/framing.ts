/**
 * Medidas tiradas da imagem de referência (1664×1340), em pixels. Trocou a imagem, troca este arquivo:
 * os pontos vêm do detector facial MediaPipe Face Landmarker rodado sobre ela.
 */
export const IMAGE = { w: 1664, h: 1340 };
export const EYES = [
  { x: 802, y: 437, half: 45, up: 15, down: 14 },
  { x: 998, y: 406, half: 45, up: 15, down: 14 },
] as const;
export const MOUTH = { x: 931, y: 627, half: 81 };
/** Arcos orbitais da imagem, por onde passam os pontos de luz. */
export const ORBITS: readonly (readonly [number, number])[][] = [
  [[720, 464], [480, 544], [240, 720], [104, 824], [144, 944], [320, 992]],
  [[1120, 608], [1360, 672], [1568, 736], [1648, 784], [1536, 896], [1376, 960]],
  [[1152, 704], [1376, 640], [1440, 480], [1360, 288]],
  [[688, 608], [480, 672], [272, 744], [400, 816], [640, 832]],
];

/**
 * Recorte que aparece num contêiner. Alto o bastante mostra o busto inteiro (as sobras viram fundo);
 * faixas baixas e ícones aproximam no rosto; contêiner estreito corta os lados sem perder o rosto.
 */
export function frameFor(width: number, height: number) {
  const aspect = width / height;
  const close = height < 260;
  const h = Math.max(close ? 760 : IMAGE.h, 620 / aspect);
  const w = h * aspect;
  const cx = w >= IMAGE.w ? IMAGE.w / 2 : Math.min(Math.max(915, w / 2), IMAGE.w - w / 2);
  return { cx: close ? 915 : cx, cy: close ? 500 : h > IMAGE.h ? h / 2 - (h - IMAGE.h) / 4 : IMAGE.h / 2, w, h };
}
