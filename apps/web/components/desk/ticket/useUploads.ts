"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, type Attachment } from "@/lib/desk/api";

export const MAX_FILES = 10;
export const MAX_BYTES = 15 * 1024 * 1024;

export type UploadError = "tooLarge" | "dailyLimit" | "uploadError";
export interface Upload {
  key: string; name: string; size: number; state: "uploading" | "done" | "error"; att?: Attachment; error?: UploadError;
  /** Miniatura local (object URL), só para imagem. */
  preview?: string;
}

/** Arquivos escolhidos, soltos ou colados na caixa de mensagem: sobem na hora e entram na mensagem ao enviar. */
export function useUploads(path: string, onTooMany: () => void) {
  const [files, setFiles] = useState<Upload[]>([]);
  const urls = useRef(new Map<string, string>());
  const forget = useCallback((key: string) => {
    const url = urls.current.get(key);
    if (url) { URL.revokeObjectURL(url); urls.current.delete(key); }
  }, []);
  useEffect(() => { const all = urls.current; return () => { all.forEach((u) => URL.revokeObjectURL(u)); all.clear(); }; }, []);

  function add(list: File[]) {
    const room = Math.max(0, MAX_FILES - files.length);
    if (list.length > room) onTooMany();
    for (const f of list.slice(0, room)) {
      const key = `${f.name}-${f.size}-${Math.random().toString(36).slice(2)}`;
      const base = { key, name: f.name, size: f.size };
      if (f.size > MAX_BYTES) { setFiles((x) => [...x, { ...base, state: "error", error: "tooLarge" }]); continue; }
      let preview: string | undefined;
      if (/^image\/(png|jpeg|gif|webp)$/.test(f.type)) { preview = URL.createObjectURL(f); urls.current.set(key, preview); }
      setFiles((x) => [...x, { ...base, preview, state: "uploading" }]);
      const patch = (p: Partial<Upload>) => setFiles((x) => x.map((u) => (u.key === key ? { ...u, ...p } : u)));
      api.upload<Attachment>(`${path}/attachments?name=${encodeURIComponent(f.name)}`, f).then(
        (att) => patch({ state: "done", att }),
        (e) => patch({ state: "error", error: e instanceof ApiError && e.code === "file_too_large" ? "tooLarge" : e instanceof ApiError && e.code === "daily_limit" ? "dailyLimit" : "uploadError" }),
      );
    }
  }
  function remove(key: string) { forget(key); setFiles((x) => x.filter((p) => p.key !== key)); }
  function clear() { files.forEach((f) => forget(f.key)); setFiles([]); }
  /** Depois de enviar: saem os que foram na mensagem; os que falharam ficam à vista. */
  function clearSent() {
    files.filter((f) => f.state === "done").forEach((f) => forget(f.key));
    setFiles((x) => x.filter((f) => f.state !== "done"));
  }

  return {
    files, add, remove, clear, clearSent, full: files.length >= MAX_FILES,
    uploading: files.some((f) => f.state === "uploading"), failed: files.some((f) => f.state === "error"),
    ids: files.filter((f) => f.state === "done").map((f) => f.att!.id),
  };
}
