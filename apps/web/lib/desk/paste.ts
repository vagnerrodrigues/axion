const pad = (n: number) => String(n).padStart(2, "0");

/**
 * Arquivos de um Ctrl+V. Excel e Word mandam o texto copiado junto com uma imagem dele: aí vale o texto.
 * O print colado chega sempre como "image.png"; a hora no nome distingue um do outro.
 */
export function pastedFiles(data: Pick<DataTransfer, "files" | "getData">, now = new Date()): File[] {
  const files = [...data.files];
  if (!files.length || (data.getData("text/html") && data.getData("text/plain").trim())) return [];
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return files.map((f) => (/^image\.\w+$/.test(f.name) ? new File([f], f.name.replace("image.", `image-${stamp}.`), { type: f.type }) : f));
}
