"use client";

import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AvatarMark } from "@/components/avatar/AvatarMark";
import { OrgAvatarPicker } from "@/components/avatar/AvatarPicker";
import { useMe, useUpdateTenant } from "@/components/desk/AppShell";
import { btn, Empty, ghostBtn, input } from "@/components/desk/ui";
import { Card, Skeleton } from "@/components/ui/primitives";
import { BEHAVIOR_FIELDS, BEHAVIOR_MODULES, type Behavior, type BehaviorSettings, type Preview } from "@/lib/ai-center/api";
import { Link } from "@/i18n/navigation";
import { api, ApiError, type TenantInfo } from "@/lib/desk/api";
import { Shell, useLoad } from "./common";
import { ConfigHistory } from "./ConfigHistory";

export function Personality() {
  const t = useTranslations("aiCenter.personality");
  const tc = useTranslations("aiCenter");
  const me = useMe();
  const [data, setData] = useState<BehaviorSettings | null>(null);
  const [failed, setFailed] = useState(false);
  const [scope, setScope] = useState("global");
  const [turn, setTurn] = useState(0);
  const load = useCallback(() => api.get<BehaviorSettings>("ai/center/behavior").then((d) => { setData(d); setTurn((n) => n + 1); }, () => setFailed(true)), []);
  useEffect(() => { void load(); }, [load]);

  return (
    <Shell>
      <p className="mb-4 max-w-3xl text-sm text-ax-muted">{t("lead")}</p>
      <NameCard onSaved={load} />
      {me.role === "admin" && <OrgAvatarPicker />}
      {failed ? <Empty>{tc("loadError")}</Empty> : !data ? <Skeleton className="h-64 w-full rounded-ax-xl" /> : (
        <>
          <Card className="p-5">
            <label className="grid max-w-sm gap-1 text-sm">{t("scope")}
              <select className={input} value={scope} onChange={(e) => setScope(e.target.value)}>
                {data.scopes.map((s) => <option key={s.scope} value={s.scope}>{t(`scopes.${s.scope.replace(":", "_") as "global"}`)}</option>)}
              </select>
            </label>
            <p className="mt-2 text-xs text-ax-muted">{t(scope === "global" ? "hintGlobal" : scope.startsWith("type:") ? "hintType" : "hintModule")}</p>
            <ScopeForm key={scope} turn={turn} scope={scope} initial={data.drafts.find((d) => d.key === scope)?.data as Behavior | undefined ?? data.scopes.find((s) => s.scope === scope)!.settings}
              hasDraft={data.drafts.some((d) => d.key === scope)} onSaved={load} />
          </Card>
          <PreviewCard key={turn} />
        </>
      )}
    </Shell>
  );
}

/** Único lugar onde o nome da assistente é configurado. Só admin grava (a API recusa os demais). */
function NameCard({ onSaved }: { onSaved: () => void }) {
  const t = useTranslations("aiCenter.personality");
  const me = useMe();
  const updateTenant = useUpdateTenant();
  const name = me.tenant?.assistantName ?? null;
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"invalid" | "failed" | null>(null);

  async function save(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError(null);
    try {
      const org = await api.patch<TenantInfo>("tenant", { assistantName: (draft ?? "").trim() });
      updateTenant({ assistantName: org.assistantName });
      setDraft(null);
      onSaved();
    } catch (x) { setError(x instanceof ApiError && x.status === 400 ? "invalid" : "failed"); }
    finally { setBusy(false); }
  }

  return (
    <Card className="mb-4 flex flex-wrap items-center gap-5 p-5">
      <AvatarMark className="size-22 rounded-full ring-1 ring-ax-info/30" />
      <div className="min-w-0 flex-1">
        <p className="text-xs text-ax-muted">{t("name")}</p>
        {draft === null ? <p className="text-lg font-semibold">{name ?? t("noName")}</p> : (
          <form onSubmit={save} className="mt-1 grid gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <input autoFocus className={`${input} w-56 max-w-full`} aria-label={t("name")} value={draft} maxLength={40} onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Escape") setDraft(null); }} />
              <button type="submit" className={btn} disabled={busy}>{t("saveName")}</button>
              <button type="button" className={ghostBtn} disabled={busy} onClick={() => setDraft(null)}>{t("cancelName")}</button>
            </div>
            <span className="text-xs text-ax-muted">{t("nameHint")}</span>
            {error && <span role="alert" className="text-xs text-ax-danger">{t(error === "invalid" ? "nameInvalid" : "nameFailed")}</span>}
          </form>
        )}
        <p className="mt-2 text-sm text-ax-muted">{t("fixed")}</p>
      </div>
      {draft === null && me.role === "admin" && <button type="button" className={ghostBtn} onClick={() => { setError(null); setDraft(name ?? ""); }}>{t("changeName")}</button>}
    </Card>
  );
}

function ScopeForm({ scope, turn, initial, hasDraft, onSaved }: { turn: number; scope: string; initial: Behavior; hasDraft: boolean; onSaved: () => void }) {
  const t = useTranslations("aiCenter.personality");
  const tg = useTranslations("aiCenter.config");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [history, setHistory] = useState(false);
  const styled = !scope.startsWith("type:");
  async function act(action: () => Promise<unknown>, done: string) {
    setBusy(true); setNotice(null);
    try { await action(); setNotice({ ok: true, text: tg(done as "saved") }); onSaved(); }
    catch (e) { setNotice({ ok: false, text: tg(e instanceof ApiError && e.code === "draft_outdated" ? "draftOutdated" : "error") }); }
    setBusy(false);
  }
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const draft = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "draft";
    const f = new FormData(e.currentTarget);
    const body = { ...Object.fromEntries(Object.keys(BEHAVIOR_FIELDS).map((k) => [k, String(f.get(k) ?? "") || null])), instructions: String(f.get("instructions") ?? "") };
    await act(() => api.put(`ai/center/config/behavior/${scope}${draft ? "?draft=true" : ""}`, body), draft ? "draftSaved" : "saved");
  }
  return (
    <>
      {hasDraft && <p role="note" className="mt-3 text-sm text-ax-warning">{tg("showingDraft")}</p>}
      <form key={turn} onSubmit={save} className="mt-4 grid gap-4 md:grid-cols-3">
        {styled && (Object.keys(BEHAVIOR_FIELDS) as (keyof typeof BEHAVIOR_FIELDS)[]).map((k) => (
          <label key={k} className="grid gap-1 text-sm">{t(`fields.${k}`)}
            <select className={input} name={k} defaultValue={initial[k] ?? ""}>
              <option value="">{t(scope === "global" ? "default" : "inherit")}</option>
              {BEHAVIOR_FIELDS[k].map((v) => <option key={v} value={v}>{t(`options.${k}.${v}` as never)}</option>)}
            </select>
          </label>
        ))}
        <label className="grid gap-1 text-sm md:col-span-3">{t("instructions")}
          <textarea className={`${input} min-h-28`} name="instructions" maxLength={1500} defaultValue={initial.instructions} placeholder={t("instructionsHint")} />
        </label>
        <div className="flex flex-wrap gap-2 md:col-span-3">
          <button className={btn} disabled={busy}>{tg("publishNow")}</button>
          <button className={ghostBtn} disabled={busy} value="draft">{tg("saveDraft")}</button>
          <Link href="/ai/lab" className={ghostBtn}>{tg("test")}</Link>
          <button type="button" className={ghostBtn} aria-expanded={history} onClick={() => setHistory(!history)}>{tg("history")}</button>
        </div>
      </form>
      {notice && <p role={notice.ok ? "status" : "alert"} className={`mt-3 text-sm ${notice.ok ? "text-ax-success" : "text-ax-danger"}`}>{notice.text}</p>}
      {history && <ConfigHistory key={turn} kind="behavior" id={scope} onPublish={(v) => void act(() => api.post(`ai/center/config/behavior/${scope}/versions/${v}/publish`, {}), "saved")} />}
    </>
  );
}

function PreviewCard() {
  const t = useTranslations("aiCenter.personality");
  const [module, setModule] = useState<(typeof BEHAVIOR_MODULES)[number]>("staff");
  const { data } = useLoad<Preview>(`ai/center/behavior/preview?module=${module}`);
  return (
    <Card className="mt-4 p-5">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="flex-1 text-[15px] font-semibold tracking-tight">{t("preview")}</h2>
        <select className={`${input} !w-auto`} aria-label={t("scope")} value={module} onChange={(e) => setModule(e.target.value as typeof module)}>
          {BEHAVIOR_MODULES.map((m) => <option key={m} value={m}>{t(`scopes.${m}`)}</option>)}
        </select>
      </div>
      <p className="mt-1 text-xs text-ax-muted">{t("previewHint")}</p>
      {data && (data.text ? <pre className="mt-3 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-ax bg-ax-bg p-3 font-sans text-xs text-ax-muted">{data.text}</pre>
        : <p className="mt-3 text-sm text-ax-muted">{t("previewEmpty")}</p>)}
    </Card>
  );
}
