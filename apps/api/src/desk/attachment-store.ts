import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { Injectable } from "@nestjs/common";

/** Tamanho máximo de um anexo (o parser de corpo bruto usa o mesmo limite). */
export const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;

/** Formato de imagem que o navegador abre com segurança, lido da assinatura do arquivo; null para o resto (SVG incluso). */
export function imageType(b: Buffer): string | null {
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  const head = b.toString("latin1", 0, 12);
  if (/^GIF8[79]a/.test(head)) return "image/gif";
  if (head.startsWith("RIFF") && head.endsWith("WEBP")) return "image/webp";
  return null;
}

/**
 * Arquivos dos anexos em disco local (volume do container em produção, ATTACHMENTS_DIR).
 * O banco guarda só metadados e a chave; trocar por S3/MinIO depois é implementar esta mesma interface.
 */
@Injectable()
export class AttachmentStore {
  private readonly root = resolve(process.env.ATTACHMENTS_DIR ?? join(process.cwd(), ".data", "attachments"));

  private path(key: string) {
    const p = resolve(this.root, key);
    if (!p.startsWith(this.root + sep)) throw new Error("invalid storage key");
    return p;
  }

  async put(key: string, data: Buffer) {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, data, { flag: "wx" });
    return createHash("sha256").update(data).digest("hex");
  }

  get(key: string) { return readFile(this.path(key)); }

  remove(key: string) { return rm(this.path(key), { force: true }); }
}
