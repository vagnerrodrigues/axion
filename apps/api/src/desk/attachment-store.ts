import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { Injectable } from "@nestjs/common";

/** Tamanho máximo de um anexo (o parser de corpo bruto usa o mesmo limite). */
export const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;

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
