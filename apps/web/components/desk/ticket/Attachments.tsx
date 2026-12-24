"use client";

import { Download, FileText } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { api, type Attachment } from "@/lib/desk/api";
import { formatBytes } from "./parts";

/** Anexos de uma mensagem. `path` é o chamado na API (equipe: tickets/:id; portal: portal/tickets/:id). */
export function AttachmentList({ items, path, onAccent, className = "" }: { items: Attachment[]; path: string; onAccent?: boolean; className?: string }) {
  if (!items.length) return null;
  return (
    <ul className={`flex flex-col gap-1.5 ${className}`}>
      {items.map((a) => <AttachmentItem key={a.id} a={a} href={api.url(`${path}/attachments/${a.id}`)} onAccent={onAccent} />)}
    </ul>
  );
}

/** Imagem vira miniatura (abre inteira em outra aba); o resto, ou imagem que não abre, é uma linha com download. */
function AttachmentItem({ a, href, onAccent }: { a: Attachment; href: string; onAccent?: boolean }) {
  const t = useTranslations("desk.workspace.chat");
  const [broken, setBroken] = useState(false);
  if (broken || !/^image\/(png|jpeg|gif|webp)$/.test(a.contentType)) return <AttachmentRow a={a} href={href} onAccent={onAccent} />;
  return (
    <li className={`w-fit max-w-full overflow-hidden rounded-xl text-xs ${onAccent ? "bg-black/15" : "border border-ax-border bg-ax-bg"}`}>
      <a href={`${href}/preview`} target="_blank" rel="noopener noreferrer" aria-label={t("openImage", { name: a.fileName })} className="block">
        {/* eslint-disable-next-line @next/next/no-img-element -- arquivo privado, servido pela API com a sessão */}
        <img src={`${href}/preview`} alt={a.fileName} loading="lazy" onError={() => setBroken(true)} className="h-44 min-w-32 max-w-full object-contain" />
      </a>
      <a href={href} download={a.fileName} aria-label={`${t("download")} ${a.fileName}`} className="flex items-center gap-2 px-2.5 py-1.5 hover:underline">
        <span className="w-0 min-w-0 flex-1 truncate font-medium">{a.fileName}</span>
        <span className={onAccent ? "opacity-75" : "text-ax-subtle"}>{formatBytes(a.sizeBytes)}</span>
        <Download aria-hidden className="size-3.5 flex-none" />
      </a>
    </li>
  );
}

function AttachmentRow({ a, href, onAccent }: { a: Attachment; href: string; onAccent?: boolean }) {
  const t = useTranslations("desk.workspace.chat");
  return (
    <li>
      <a href={href} download={a.fileName}
        className={`group flex min-w-[220px] max-w-sm items-center gap-2.5 rounded-xl px-3 py-2 text-xs transition-colors ${onAccent ? "bg-black/15 hover:bg-black/25" : "border border-ax-border bg-ax-bg hover:border-ax-border-strong"}`}>
        <span className={`grid size-8 flex-none place-items-center rounded-lg ${onAccent ? "bg-black/15" : "bg-ax-surface-3 text-ax-muted"}`}><FileText aria-hidden className="size-4" /></span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{a.fileName}</span>
          <span className={onAccent ? "opacity-75" : "text-ax-subtle"}>{formatBytes(a.sizeBytes)}</span>
        </span>
        <span className={`inline-flex flex-none items-center gap-1 font-medium ${onAccent ? "" : "text-ax-accent"}`}><Download aria-hidden className="size-3.5" />{t("download")}</span>
      </a>
    </li>
  );
}
