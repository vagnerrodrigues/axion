"use client";

import { ThumbsDown, ThumbsUp } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { btn, input } from "@/components/desk/ui";
import { iconBtn } from "@/components/desk/ticket/parts";
import { ROUTES, type AssistantFeedback, type Audience } from "@/lib/assistant/api";
import { api } from "@/lib/desk/api";

/** "Ajudou ou não" numa resposta da IA. Quando não ajudou, a pessoa pode dizer o que era certo. */
export function Feedback({ audience, messageId, value }: { audience: Audience; messageId: string; value: AssistantFeedback | null }) {
  const t = useTranslations("assistant.feedback");
  const [rating, setRating] = useState(value);
  const [asking, setAsking] = useState(false);
  const [text, setText] = useState(value?.correction ?? "");
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  async function save(helped: boolean, correction?: string) {
    setBusy(true); setFailed(false);
    try {
      setRating(await api.put<AssistantFeedback>(`${ROUTES[audience].chat}/messages/${messageId}/feedback`, { helped, correction }));
      // O "não ajudou" já fica gravado; a caixa só completa com a correção.
      setAsking(!helped && correction === undefined);
    } catch { setFailed(true); } finally { setBusy(false); }
  }

  const thumb = (helped: boolean, Icon: typeof ThumbsUp) => (
    <button type="button" className={`${iconBtn} ${rating?.helped === helped ? (helped ? "text-ax-success" : "text-ax-warning") : "text-ax-muted"}`}
      title={t(helped ? "yes" : "no")} aria-label={t(helped ? "yes" : "no")} aria-pressed={rating?.helped === helped} disabled={busy}
      onClick={() => void save(helped, helped ? undefined : rating?.correction ?? undefined)}>
      <Icon aria-hidden className="size-3.5" />
    </button>
  );

  return (
    <div className="mt-1.5">
      <div className="flex items-center gap-0.5">
        {thumb(true, ThumbsUp)}{thumb(false, ThumbsDown)}
        {rating && !asking && <span role="status" className="ml-1.5 text-xs text-ax-muted">{t("thanks")}</span>}
      </div>
      {asking && (
        <form className="mt-1.5 grid gap-2" onSubmit={(e) => { e.preventDefault(); void save(false, text); }}>
          <label className="grid gap-1 text-xs text-ax-muted">{t("correctionLabel")}
            <textarea className={`${input} min-h-20 text-sm text-ax-text`} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} autoFocus />
          </label>
          <p className="text-xs text-ax-muted">{t(audience === "portal" ? "sharedPortal" : "shared")}</p>
          <button type="submit" className={`${btn} justify-self-start`} disabled={busy || !text.trim()}>{t("send")}</button>
        </form>
      )}
      {failed && <p role="alert" className="mt-1 text-xs text-ax-danger">{t("error")}</p>}
    </div>
  );
}
