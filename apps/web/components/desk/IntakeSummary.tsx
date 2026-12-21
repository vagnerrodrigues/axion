"use client";

import { Sparkles } from "lucide-react";
import { useTranslations } from "next-intl";
import type { Intake } from "@/lib/desk/intake";

/**
 * Resumo da abertura feita em conversa com o assistente: o problema em destaque e as respostas
 * do cliente às perguntas de triagem, uma por linha. Usado no portal e na tela da equipe.
 */
export function IntakeSummary({ intake, tone = "surface" }: { intake: Intake; tone?: "surface" | "plain" }) {
  const t = useTranslations("portal.intake");
  return (
    <div className="space-y-3">
      <p className="whitespace-pre-wrap text-[15px] font-medium leading-relaxed">{intake.problem}</p>
      <dl className={`grid gap-2.5 ${tone === "surface" ? "rounded-ax-lg border border-ax-border bg-ax-bg/60 p-3.5" : ""}`}>
        {intake.answers.map((a, i) => (
          <div key={i} className="grid gap-0.5 border-l-2 border-ax-accent/60 pl-3">
            <dt className="text-xs text-ax-muted">{a.question}</dt>
            <dd className="whitespace-pre-wrap text-sm font-medium text-ax-text">{a.answer}</dd>
          </div>
        ))}
      </dl>
      {intake.notes.map((n, i) => <p key={i} className="whitespace-pre-wrap text-sm text-ax-text/90">{n}</p>)}
      <p className="inline-flex items-center gap-1.5 text-[11px] text-ax-subtle"><Sparkles aria-hidden className="size-3 text-ax-accent" />{t("viaAssistant")}</p>
    </div>
  );
}
