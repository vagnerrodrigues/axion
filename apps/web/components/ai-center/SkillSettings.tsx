"use client";

import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { btn, ghostBtn, input } from "@/components/desk/ui";
import { Link } from "@/i18n/navigation";
import type { SkillRow, SkillSettings as Data } from "@/lib/ai-center/api";
import { api, ApiError } from "@/lib/desk/api";
import { ConfigHistory } from "./ConfigHistory";

/** Ajuste de uma habilidade: ligar, restringir, instruir, testar e voltar atrás. */
export function SkillManage({ skill, onChange }: { skill: SkillRow; onChange: () => void }) {
  const t = useTranslations("aiCenter.skillSettings");
  const tg = useTranslations("aiCenter.config");
  const [data, setData] = useState<Data | null>(null);
  const [turn, setTurn] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [history, setHistory] = useState(false);
  const load = useCallback(() => api.get<Data>("ai/center/skill-settings").then((d) => { setData(d); setTurn((n) => n + 1); }, () => setNotice({ ok: false, text: tg("error") })), [tg]);
  useEffect(() => { void load(); }, [load]);
  if (!data) return notice ? <p role="alert" className="mt-3 text-sm text-ax-danger">{notice.text}</p> : null;
  const current = data.items.find((i) => i.key === skill.key)!;
  const draft = data.drafts.find((d) => d.key === skill.key)?.data;
  const initial = { ...current, ...draft };

  async function act(action: () => Promise<unknown>, done: "saved" | "draftSaved") {
    setBusy(true); setNotice(null);
    try { await action(); setNotice({ ok: true, text: tg(done) }); await load(); onChange(); }
    catch (e) { setNotice({ ok: false, text: tg(e instanceof ApiError && e.code === "draft_outdated" ? "draftOutdated" : "error") }); }
    setBusy(false);
  }
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const isDraft = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "draft";
    const f = new FormData(e.currentTarget);
    await act(() => api.put(`ai/center/config/skill/${skill.key}${isDraft ? "?draft=true" : ""}`,
      { enabled: f.get("enabled") === "on", managersOnly: f.get("managersOnly") === "on", instructions: String(f.get("instructions") ?? "") }), isDraft ? "draftSaved" : "saved");
  }

  return (
    <div className="mt-3 border-t border-ax-border pt-3 text-sm">
      {draft && <p role="note" className="mb-2 text-xs text-ax-warning">{tg("showingDraft")}</p>}
      <p className="text-xs text-ax-muted">{t(`depends.${skill.autonomy}`)}</p>
      <form key={turn} onSubmit={save} className="mt-3 grid gap-3">
        <label className="flex items-center gap-2"><input type="checkbox" name="enabled" defaultChecked={initial.enabled} />{t("enabled")}</label>
        {!skill.managersOnly && skill.source === "assistant" && <label className="flex items-center gap-2"><input type="checkbox" name="managersOnly" defaultChecked={initial.managersOnly} />{t("managersOnly")}</label>}
        <label className="grid gap-1">{t("instructions")}
          <textarea className={`${input} min-h-20`} name="instructions" maxLength={600} defaultValue={initial.instructions} placeholder={t("instructionsHint")} />
        </label>
        <p className="text-xs text-ax-muted">{t("examples", { n: current.examples })} <Link href="/ai/training/examples" className="text-ax-accent hover:underline">{t("seeExamples")}</Link></p>
        <div className="flex flex-wrap gap-2">
          <button className={btn} disabled={busy}>{tg("publishNow")}</button>
          <button className={ghostBtn} disabled={busy} value="draft">{tg("saveDraft")}</button>
          <Link href="/ai/lab" className={ghostBtn}>{tg("test")}</Link>
          <button type="button" className={ghostBtn} aria-expanded={history} onClick={() => setHistory(!history)}>{tg("history")}</button>
        </div>
      </form>
      {notice && <p role={notice.ok ? "status" : "alert"} className={`mt-2 ${notice.ok ? "text-ax-success" : "text-ax-danger"}`}>{notice.text}</p>}
      {history && <ConfigHistory key={turn} kind="skill" id={skill.key} onPublish={(v) => void act(() => api.post(`ai/center/config/skill/${skill.key}/versions/${v}/publish`, {}), "saved")} />}
    </div>
  );
}
