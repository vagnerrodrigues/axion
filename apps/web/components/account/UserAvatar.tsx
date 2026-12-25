"use client";

import { useState } from "react";
import { Avatar } from "@/components/ui/primitives";
import { api } from "@/lib/desk/api";

/** Foto da própria pessoa, em círculo; sem foto (ou se ela não carregar), as iniciais. */
export function UserAvatar({ name, version, size = 36 }: { name: string; version?: string | null; size?: number }) {
  const [broken, setBroken] = useState<string | null>(null);
  if (!version || broken === version) return <Avatar name={name} size={size} tone={1} />;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- rota autenticada por cookie, fora do otimizador de imagens
    <img src={api.url(`account/avatar?v=${version}`)} alt="" width={size} height={size} onError={() => setBroken(version)}
      style={{ width: size, height: size }} className="flex-none rounded-full object-cover ring-1 ring-ax-border-strong" />
  );
}
