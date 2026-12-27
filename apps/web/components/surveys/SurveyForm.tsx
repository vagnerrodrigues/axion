"use client";

import { useTranslations } from "next-intl";
import { useState, type FormEvent } from "react";
import { btn, input } from "@/components/desk/ui";
import { ApiError } from "@/lib/desk/api";

/** Nota e comentário. CSAT vai de 1 a 5; NPS, de 0 a 10. */
export function SurveyForm({ kind, send }: { kind: "csat" | "nps"; send: (a: { score: number; comment?: string }) => Promise<unknown> }) {
  const t = useTranslations("surveys.form");
  const [score, setScore] = useState<number | null>(null);
  const [comment, setComment] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [error, setError] = useState<string | null>(null);
  const values = kind === "csat" ? [1, 2, 3, 4, 5] : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

  async function submit(e: FormEvent) {
    e.preventDefault(); if (score === null) return;
    setState("busy"); setError(null);
    try { await send({ score, comment: comment.trim() || undefined }); setState("done"); }
    catch (x) {
      setState("idle");
      const code = x instanceof ApiError ? x.code : "";
      setError(t(code === "already_answered" ? "alreadyAnswered" : code === "survey_expired" ? "expired" : "error"));
    }
  }

  if (state === "done") return <p role="status" className="text-sm font-medium text-ax-success">{t("thanks")}</p>;
  return (
    <form onSubmit={submit} className="grid gap-3">
      <fieldset>
        <legend className="mb-2 text-sm font-medium">{t(kind === "csat" ? "csatQuestion" : "npsQuestion")}</legend>
        <div className="flex flex-wrap gap-2">
          {values.map((v) => (
            <label key={v} className={`grid size-10 cursor-pointer place-items-center rounded-ax border text-sm font-semibold has-focus-visible:outline-2 has-focus-visible:outline-ax-accent ${score === v ? "border-ax-accent bg-ax-accent text-ax-accent-contrast" : "border-ax-border hover:bg-ax-surface-2"}`}>
              <input type="radio" name="score" className="sr-only" checked={score === v} onChange={() => setScore(v)} />{v}
            </label>
          ))}
        </div>
        <div className="mt-1 flex max-w-md justify-between text-xs text-ax-muted"><span>{t(kind === "csat" ? "csatLow" : "npsLow")}</span><span>{t(kind === "csat" ? "csatHigh" : "npsHigh")}</span></div>
      </fieldset>
      <label className="grid gap-1 text-sm">{t("comment")}
        <textarea className={input} rows={3} maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} />
      </label>
      {error && <p role="alert" className="text-sm text-ax-danger">{error}</p>}
      <button type="submit" className={`${btn} justify-self-start`} disabled={score === null || state === "busy"}>{t("send")}</button>
    </form>
  );
}
