export const MAX_AVATAR_BYTES = 1024 * 1024;
export const MIN_AVATAR_SIDE = 64;
export const MAX_AVATAR_SIDE = 1024;

/**
 * Tipo e dimensões lidos dos bytes (nunca do tipo declarado). Só PNG e JPEG: é o que a tela envia depois de recortar.
 * null = não é uma dessas imagens, ou o cabeçalho está quebrado.
 */
export function avatarInfo(b: Buffer): { type: "image/png" | "image/jpeg"; width: number; height: number } | null {
  if (b.length >= 24 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) && b.toString("latin1", 12, 16) === "IHDR")
    return { type: "image/png", width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) return null;
  for (let i = 2; i + 9 < b.length;) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1]!;
    if (marker === 0xff) { i++; continue; }
    // SOF0..SOF15, menos DHT (C4), JPG (C8) e DAC (CC): é onde ficam as dimensões.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return { type: "image/jpeg", width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}
