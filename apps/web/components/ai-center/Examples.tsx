"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { btn, Empty, ghostBtn, input } from "@/components/desk/ui";
import { Card, Skeleton } from "@/components/ui/primitives";
import { AUDIENCES, SKILL_KEYS, type Example, type ExampleVersion } from "@/lib/ai-center/api";
import { api, type Category } from "@/lib/desk/api";
import { Shell, TrainingTabs } from "./common";

const TEXT = ["context", "question", "expectedAnswer", "procedure", "avoidAnswer", "notes"] as const;
const REQUIRED: readonly string[] = ["question", "expectedAnswer"];

export function Examples() {
  const t = useTranslations("aiCenter.examples");
  const tc = useTranslations("aiCenter");
  const [items, setItems] = useState<Example[] | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  const [error, setError] = useState<"loadError" | "saveError" | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [history, setHistory] = useState<{ id: string; versions: ExampleVersion[] } | null>(null);
  const load = useCallback(() => api.get<{ items: Example[] }>("ai/center/examples").then((d) => setItems(d.items), () => setError("loadError")), []);
  useEffect(() => { void load(); api.get<Category[]>("categories").then(setCategories, () => {}); }, [load]);

  async function change(action: () => Promise<unknown>) {
    setError(null);
    try { await action(); setEditing(null); setHistory(null); await load(); }
    catch { setError("saveError"); }
  }
  const form = (e?: Example) => <ExampleForm initial={e} categories={categories} onCancel={() => setEditing(null)}
    onSave={(body) => change(() => (e ? api.patch(`ai/center/examples/${e.id}`, body) : api.post("ai/center/examples", body)))} />;
  async function versions(id: string) {
    if (history?.id === id) return setHistory(null);
    try { setHistory({ id, versions: await api.get<ExampleVersion[]>(`ai/center/examples/${id}/versions`) }); }
    catch { setError("loadError"); }
  }

  return (
    <Shell actions={<button type="button" className={btn} onClick={() => setEditing("new")}>{t("new")}</button>}>
      <TrainingTabs />
      <p className="mb-4 max-w-3xl text-sm text-ax-muted">{t("lead")}</p>
      {error && <p role="alert" className="mb-3 text-sm text-ax-danger">{error === "loadError" ? tc("loadError") : t("saveError")}</p>}
      {editing === "new" && <Card className="mb-4 p-5">{form()}</Card>}
      {!items ? (error !== "loadError" && <Skeleton className="h-48 w-full rounded-ax-xl" />) : !items.length ? <Empty>{t("empty")}</Empty> : (
        <ul className="space-y-3">
          {items.map((x) => (
            <li key={x.id}>
              <Card className="p-5">
                {editing === x.id ? form(x) : (
                  <>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className={`min-w-0 flex-1 text-[15px] font-semibold ${x.active ? "" : "text-ax-muted"}`}>{x.name}</h2>
                      {[x.categoryName, x.skill ? tc(`skill.${x.skill}.name` as never) : null, t(`audiences.${x.audience}`), t("version", { n: x.version })].filter(Boolean).map((v) => (
                        <span key={v} className="rounded bg-ax-surface-3 px-1.5 py-0.5 text-[11px] text-ax-muted">{v}</span>
                      ))}
                      {!x.active && <span className="rounded bg-ax-warning/15 px-1.5 py-0.5 text-[11px] font-medium text-ax-warning">{t("off")}</span>}
                    </div>
                    <p className="mt-2 break-words text-sm"><span className="text-ax-muted">{t("fields.question")}: </span>{x.question}</p>
                    <p className="mt-1 line-clamp-3 whitespace-pre-wrap break-words text-sm text-ax-muted">{x.expectedAnswer}</p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button type="button" className={ghostBtn} onClick={() => setEditing(x.id)}>{t("edit")}</button>
                      <button type="button" className={ghostBtn} onClick={() => void change(() => api.patch(`ai/center/examples/${x.id}`, { active: !x.active }))}>{t(x.active ? "disable" : "enable")}</button>
                      <button type="button" className={ghostBtn} aria-expanded={history?.id === x.id} onClick={() => void versions(x.id)}>{t("versions")}</button>
                      <button type="button" className={ghostBtn} onClick={() => { if (window.confirm(t("confirmDelete", { title: x.name }))) void change(() => api.del(`ai/center/examples/${x.id}`)); }}>{t("delete")}</button>
                    </div>
                    {history?.id === x.id && <History versions={history.versions} current={x.version} onRestore={(v) => void change(() => api.post(`ai/center/examples/${x.id}/versions/${v}/restore`, {}))} />}
                  </>
                )}
              </Card>
            </li>
          ))}
        </ul>
      )}
    </Shell>
  );
}

function History({ versions, current, onRestore }: { versions: ExampleVersion[]; current: number; onRestore: (v: number) => void }) {
  const t = useTranslations("aiCenter.examples");
  const format = useFormatter();
  return (
    <ul className="mt-3 divide-y divide-ax-border border-t border-ax-border text-sm">
      {versions.map((v) => (
        <li key={v.version} className="flex flex-wrap items-center gap-2 py-2">
          <span className="font-medium">{t("version", { n: v.version })}</span>
          <span className="text-xs text-ax-muted">{[v.person, format.dateTime(new Date(v.createdAt), { dateStyle: "short", timeStyle: "short" })].filter(Boolean).join(" · ")}</span>
          <span className="min-w-0 basis-full truncate text-xs text-ax-muted">{v.data.expectedAnswer}</span>
          {v.version !== current && <button type="button" className={ghostBtn} onClick={() => onRestore(v.version)}>{t("restore")}</button>}
        </li>
      ))}
    </ul>
  );
}

function ExampleForm({ initial, categories, onSave, onCancel }: { initial?: Example; categories: Category[]; onSave: (body: Record<string, unknown>) => Promise<void>; onCancel: () => void }) {
  const t = useTranslations("aiCenter.examples");
  const tc = useTranslations("aiCenter");
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const value = (k: string) => String(f.get(k) ?? "").trim();
    setBusy(true);
    await onSave({
      name: value("name"), ...Object.fromEntries(TEXT.map((k) => [k, value(k)])), skill: value("skill") || null, categoryId: value("categoryId") || null, audience: value("audience"),
    });
    setBusy(false);
  }
  const label = "grid min-w-0 content-start gap-1 text-sm";
  return (
    <form onSubmit={submit} className="grid gap-4 md:grid-cols-3">
      <label className={`${label} md:col-span-3`}>{t("fields.name")}<input className={input} name="name" required minLength={3} maxLength={120} defaultValue={initial?.name} /></label>
      {TEXT.map((k) => (
        <label key={k} className={`${label} md:col-span-3`}>{t(`fields.${k}`)}
          <textarea className={`${input} min-h-20`} name={k} maxLength={2000} required={REQUIRED.includes(k)} minLength={REQUIRED.includes(k) ? 3 : undefined} defaultValue={initial?.[k] ?? ""} />
        </label>
      ))}
      <label className={label}>{t("fields.category")}
        <select key={categories.length} className={input} name="categoryId" defaultValue={initial?.categoryId ?? ""}>
          <option value="">{t("fields.none")}</option>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      <label className={label}>{t("fields.skill")}
        <select className={input} name="skill" defaultValue={initial?.skill ?? ""}>
          <option value="">{t("fields.none")}</option>
          {SKILL_KEYS.map((k) => <option key={k} value={k}>{tc(`skill.${k}.name` as never)}</option>)}
        </select>
      </label>
      <label className={label}>{t("fields.audience")}
        <select className={input} name="audience" defaultValue={initial?.audience ?? "all"}>{AUDIENCES.map((a) => <option key={a} value={a}>{t(`audiences.${a}`)}</option>)}</select>
      </label>
      <div className="flex gap-2 md:col-span-3">
        <button className={btn} disabled={busy}>{t("save")}</button>
        <button type="button" className={ghostBtn} onClick={onCancel}>{t("cancel")}</button>
      </div>
    </form>
  );
}
