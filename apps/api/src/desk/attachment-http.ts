import { BadRequestException, StreamableFile, UnsupportedMediaTypeException } from "@nestjs/common";
import type { Request, Response } from "express";
import { imageType, MAX_ATTACHMENT_BYTES } from "./attachment-store.js";

/** Corpo bruto (application/octet-stream) de um anexo; o tipo declarado vem em x-file-type. */
export function readUpload(req: Request, fileType: string | undefined) {
  const data = req.body as unknown;
  if (!Buffer.isBuffer(data)) throw new BadRequestException({ code: "expected_octet_stream" });
  if (data.length > MAX_ATTACHMENT_BYTES) throw new BadRequestException({ code: "file_too_large" });
  return { data, contentType: fileType && /^[\w.+-]+\/[\w.+-]+$/.test(fileType) ? fileType : "application/octet-stream" };
}

const headers = { "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store" };

/** Sempre como download: nada enviado por terceiros é renderizado na origem da aplicação. */
export function sendDownload(res: Response, f: { fileName: string; data: Buffer }) {
  res.set({ ...headers, "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(f.fileName)}` });
  return new StreamableFile(f.data);
}

/** Única exceção: imagem reconhecida pelos bytes (nunca pelo tipo declarado; SVG fica de fora), sem poder executar nada. */
export function sendImage(res: Response, f: { fileName: string; data: Buffer }) {
  const type = imageType(f.data);
  if (!type) throw new UnsupportedMediaTypeException({ code: "not_an_image" });
  res.set({
    ...headers, "Content-Type": type, "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(f.fileName)}`,
    "Content-Security-Policy": "default-src 'none'; sandbox",
  });
  return new StreamableFile(f.data);
}
