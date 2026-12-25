/**
 * Medidas tiradas da imagem de referência (1672×941), em pixels. Trocou a imagem, troca este arquivo:
 * os pontos vêm do detector facial MediaPipe Face Landmarker rodado sobre ela.
 */
export const IMAGE = { w: 1672, h: 941 };
export const EYES = [
  { x: 732, y: 320, half: 50, up: 19, down: 17 },
  { x: 965, y: 324, half: 51, up: 19, down: 17 },
] as const;
export const MOUTH = { x: 859, y: 550, half: 88 };
/** Arcos orbitais da imagem, por onde passam os pontos de luz. */
export const ORBITS: readonly (readonly [number, number])[][] = [
  [[300, 322], [185, 385], [185, 440], [265, 503], [430, 548], [640, 573]],
  [[1005, 598], [1198, 640], [1285, 725], [1293, 800], [1220, 846], [1000, 905]],
  [[1120, 590], [1340, 650], [1452, 722], [1405, 795], [1222, 848]],
  [[1470, 384], [1390, 415], [1250, 450], [1110, 474]],
  [[1085, 290], [1225, 252], [1312, 213], [1326, 172], [1272, 122]],
];

/**
 * Recorte da imagem que aparece num contêiner: largo mostra tudo, estreito corta os lados sem perder o rosto,
 * e tamanhos de ícone aproximam na cabeça. Pode passar da borda da imagem (vira fundo).
 */
export function frameFor(width: number, height: number) {
  const aspect = width / height;
  if (Math.min(width, height) < 170) {
    const h = Math.max(640, 620 / aspect);
    return { cx: 858, cy: 390, w: h * aspect, h };
  }
  // Nunca corta menos que a largura do rosto com folga (760) nem mostra além da imagem sem precisar.
  const h = Math.max(IMAGE.h, 760 / aspect);
  const w = h * aspect;
  return { cx: w >= IMAGE.w ? IMAGE.w / 2 : Math.min(Math.max(858, w / 2), IMAGE.w - w / 2), cy: IMAGE.h / 2, w, h };
}
