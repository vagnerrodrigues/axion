"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { btn, ghostBtn, input } from "@/components/desk/ui";
import { AUDIENCES, type Guidance } from "@/lib/ai-center/api";
import { api, ApiError } from "@/lib/desk/api";

export type Draft = Pick<Guidance, "title" | "content" | "audience" | "active">;

/** Cria ou edita uma orientação. Usado na aba de orientações e direto numa resposta mal avaliada. */
export function GuidanceForm({ id, initial, feedbackId, onSaved, onCancel }: { id?: string; initial: Draft; feedbackId?: string; onSaved: () => void; onCancel: () => void }) {
  const t = useTranslations("aiCenter.guidance");
  const [draft, setDraft] = useState(initial);
  const [error, setError] = useState<"limit" | "saveError" | null>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      if (id) await api.patch(`ai/center/guidance/${id}`, draft);
      else await api.post("ai/center/guidance", { ...draft, feedbackId });
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError && err.code === "guidance_limit" ? "limit" : "saveError");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="grid gap-3">
      <label className="grid gap-1 text-xs text-ax-muted">{t("subject")}
        <input className={`${input} text-ax-text`} required maxLength={120} placeholder={t("subjectHint")} value={draft.title} onChange={(e) => set("title", e.target.value)} />
      </label>
      <label className="grid gap-1 text-xs text-ax-muted">{t("content")}
        <textarea className={`${input} min-h-32 text-ax-text`} required maxLength={2000} placeholder={t("contentHint")} value={draft.content} onChange={(e) => set("content", e.target.value)} />
      </label>
      <label className="grid gap-1 text-xs text-ax-muted sm:max-w-72">{t("audience")}
        <select className={`${input} text-ax-text`} value={draft.audience} onChange={(e) => set("audience", e.target.value as Draft["audience"])}>
          {AUDIENCES.map((a) => <option key={a} value={a}>{t(`audiences.${a}`)}</option>)}
        </select>
      </label>
      {error && <p role="alert" className="text-sm text-ax-danger">{t(error)}</p>}
      <div className="flex gap-2">
        <button type="submit" className={btn} disabled={busy}>{t("save")}</button>
        <button type="button" className={ghostBtn} onClick={onCancel}>{t("cancel")}</button>
      </div>
    </form>
  );
}
