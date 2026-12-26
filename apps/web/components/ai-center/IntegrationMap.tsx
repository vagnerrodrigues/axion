"use client";

import { useTranslations } from "next-intl";
import type { Connection } from "@/lib/ai-center/api";
import { NeuralCore } from "./NeuralCore";

const COLOR = { up: "var(--ax-success)", configured: "var(--ax-info)", down: "var(--ax-danger)", off: "var(--ax-border-strong)" } as const;

/**
 * Mapa do ecossistema: o núcleo da IA no centro e cada conexão ao redor, com o estado real.
 * Só a linha de uma conexão ativa é cheia. No celular a lista abaixo basta.
 */
export function IntegrationMap({ items }: { items: Connection[] }) {
  const t = useTranslations("aiCenter.integrations");
  const nodes = items.filter((i) => i.key !== "model").map((c, n, all) => {
    const angle = (n / all.length) * Math.PI * 2 - Math.PI / 2;
    return { ...c, x: 50 + Math.cos(angle) * 40, y: 50 + Math.sin(angle) * 40 };
  });
  const model = items.find((i) => i.key === "model");
  return (
    <figure aria-label={t("map")} className="relative mb-5 hidden h-[26rem] rounded-ax-xl border border-ax-border bg-ax-surface md:block">
      <svg aria-hidden viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full">
        {nodes.map((c) => <line key={c.key} x1="50" y1="50" x2={c.x} y2={c.y} style={{ stroke: COLOR[c.status] }} strokeWidth={1.5} vectorEffect="non-scaling-stroke"
          strokeDasharray={c.status === "up" || c.status === "configured" ? undefined : "4 6"} />)}
      </svg>
      <a href="#conn-model" className="absolute left-1/2 top-1/2 grid -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-ax-surface">
        <NeuralCore active={model?.status === "up"} className="size-28" />
        <span className="sr-only">{t("names.model.name")}: {model && t(`status.${model.status}`)}</span>
      </a>
      {nodes.map((c) => (
        <a key={c.key} href={`#conn-${c.key}`} style={{ left: `${c.x}%`, top: `${c.y}%` }}
          className="absolute w-36 -translate-x-1/2 -translate-y-1/2 rounded-ax border border-ax-border bg-ax-surface-2 px-2.5 py-1.5 text-center hover:border-ax-info">
          <span className="block truncate text-xs font-medium">{t(`names.${c.key}.name`)}</span>
          <span className="flex items-center justify-center gap-1.5 text-[11px] text-ax-muted">
            <span aria-hidden className="size-2 rounded-full" style={{ background: COLOR[c.status] }} />{t(`status.${c.status}`)}
          </span>
        </a>
      ))}
    </figure>
  );
}
