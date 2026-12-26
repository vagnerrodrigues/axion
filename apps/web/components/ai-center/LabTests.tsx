"use client";

import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { btn, Empty, ghostBtn, input } from "@/components/desk/ui";
import { Spinner } from "@/components/desk/ticket/parts";
import { Card, Skeleton } from "@/components/ui/primitives";
import { BEHAVIOR_MODULES, isSkill, VERDICTS, type LabOptions, type TestRun } from "@/lib/ai-center/api";
import { api, ApiError } from "@/lib/desk/api";

interface Requester { id: string; name: string; client: string }
const ERRORS = ["ai_unavailable", "ai_quota", "contact_required", "draft_outdated", "not_approved", "nothing_to_publish", "already_published", "ai_disabled", "module_disabled"] as const;

/** Testes isolados: escolher versões, simular, avaliar, comparar e publicar o que foi aprovado. */
export function LabTests() {
  const t = useTranslations("aiCenter.labTests");
  const ts = useTranslations("aiCenter");
  const locale = useLocale();
  const [runs, setRuns] = useState<TestRun[] | null>(null);
  const [options, setOptions] = useState<LabOptions | null>(null);
  const [people, setPeople] = useState<Requester[]>([]);
  const [audience, setAudience] = useState<(typeof BEHAVIOR_MODULES)[number]>("staff");
  const [drafts, setDrafts] = useState<string[]>([]);
  const [documents, setDocuments] = useState<string[]>([]);
  const [compare, setCompare] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => Promise.all([
    api.get<{ items: TestRun[] }>("ai/center/lab/runs").then((r) => setRuns(r.items)),
    api.get<LabOptions>("ai/center/lab/options").then(setOptions),
  ]).catch(() => setError(t("errors.generic"))), [t]);
  useEffect(() => { void load(); api.get<Requester[]>("ai/center/training/requesters").then(setPeople, () => {}); }, [load]);

  const fail = (e: unknown) => {
    const code = e instanceof ApiError ? e.code : "";
    setError((ERRORS as readonly string[]).includes(code) ? t(`errors.${code as "ai_quota"}`) : t("errors.generic"));
  };
  const keyName = (kind: string, key: string) => kind === "skill" ? (isSkill(key) ? ts(`skill.${key}.name`) : key) : ts(`personality.scopes.${key.replace(":", "_") as "global"}`);
  const versionId = (v: { kind: string; key: string; version: number }) => `${v.kind}|${v.key}|${v.version}`;

  async function run(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const chosen = (options?.versions ?? []).filter((v) => drafts.includes(versionId(v))).map(({ kind, key, version }) => ({ kind, key, version }));
    const body = {
      audience, question: String(f.get("question")), description: String(f.get("description") ?? ""), locale,
      contactId: audience === "portal" ? String(f.get("contactId") ?? "") || undefined : undefined,
      knowledge: f.get("knowledge") === "on", drafts: chosen, documents,
    };
    setBusy(true); setError(null);
    try {
      // Comparar = o mesmo pedido duas vezes: como está publicado e com o que foi escolhido.
      const both = f.get("compare") === "on" && (chosen.length > 0 || documents.length > 0);
      const ids: string[] = [];
      if (both) ids.push((await api.post<{ id: string }>("ai/center/lab/runs", { ...body, drafts: [], documents: [] })).id);
      ids.push((await api.post<{ id: string }>("ai/center/lab/runs", body)).id);
      await load();
      setCompare(both ? ids : []);
    } catch (err) { fail(err); }
    setBusy(false);
  }

  const toggle = (list: string[], set: (v: string[]) => void, id: string) => set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const compared = compare.map((id) => runs?.find((r) => r.id === id)).filter((r): r is TestRun => !!r);
  const card = (r: TestRun) => <Result key={`${r.id}:${r.verdict}:${r.publishedAt}`} r={r} keyName={keyName} onChange={load} onFail={fail}
    selected={compare.includes(r.id)} onSelect={() => setCompare((c) => (c.includes(r.id) ? c.filter((x) => x !== r.id) : [...c, r.id].slice(-2)))} />;

  return (
    <section aria-label={t("title")}>
      <p className="mb-4 max-w-3xl text-sm text-ax-muted">{t("lead")}</p>
      <Card className="p-5">
        <form onSubmit={run} className="grid gap-4 md:grid-cols-2">
          <label className="grid gap-1 text-sm">{t("audience")}
            <select className={input} value={audience} onChange={(e) => setAudience(e.target.value as typeof audience)}>
              {BEHAVIOR_MODULES.map((m) => <option key={m} value={m}>{t(`audiences.${m}`)}</option>)}
            </select>
          </label>
          {audience === "portal" && (
            <label className="grid gap-1 text-sm">{t("contact")}
              <select key={people.length} className={input} name="contactId" required>
                {people.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.client}</option>)}
              </select>
              {!people.length && <span className="text-xs text-ax-warning">{t("errors.contact_required")}</span>}
            </label>
          )}
          <label className="grid gap-1 text-sm md:col-span-2">{t(audience === "triage" ? "subject" : "question")}
            <input className={input} name="question" required minLength={3} maxLength={4000} />
          </label>
          <label className="grid gap-1 text-sm md:col-span-2">{t("description")}
            <textarea className={`${input} min-h-20`} name="description" maxLength={4000} />
          </label>
          <fieldset className="text-sm">
            <legend className="mb-1 font-medium">{t("versions")}</legend>
            {!options?.versions.length ? <p className="text-xs text-ax-muted">{t("noVersions")}</p> : (
              <ul className="max-h-40 space-y-1 overflow-auto">
                {options.versions.map((v) => (
                  <li key={versionId(v)}><label className="flex items-center gap-2">
                    <input type="checkbox" checked={drafts.includes(versionId(v))} onChange={() => toggle(drafts, setDrafts, versionId(v))} />
                    {keyName(v.kind, v.key)} · {t("versionN", { n: v.version })} {v.draft && <span className="text-[11px] text-ax-warning">{t("draft")}</span>}
                  </label></li>
                ))}
              </ul>
            )}
          </fieldset>
          <fieldset className="text-sm">
            <legend className="mb-1 font-medium">{t("documents")}</legend>
            {!options?.documents.length ? <p className="text-xs text-ax-muted">{t("noDocuments")}</p> : (
              <ul className="max-h-40 space-y-1 overflow-auto">
                {options.documents.map((d) => (
                  <li key={d.id}><label className="flex items-center gap-2">
                    <input type="checkbox" checked={documents.includes(d.id)} disabled={!documents.includes(d.id) && documents.length >= 3} onChange={() => toggle(documents, setDocuments, d.id)} />
                    {d.title} · {t("versionN", { n: d.version })}
                  </label></li>
                ))}
              </ul>
            )}
          </fieldset>
          <div className="flex flex-wrap items-center gap-4 text-sm md:col-span-2">
            <label className="flex items-center gap-2"><input type="checkbox" name="knowledge" defaultChecked />{t("knowledge")}</label>
            <label className="flex items-center gap-2"><input type="checkbox" name="compare" />{t("compare")}</label>
            <button className={`${btn} ml-auto`} disabled={busy}>{t(busy ? "running" : "run")}</button>
          </div>
        </form>
        {busy && <p role="status" className="mt-3 flex items-center gap-2 text-sm text-ax-muted"><Spinner className="size-3.5" />{t("wait")}</p>}
        {error && <p role="alert" className="mt-3 text-sm text-ax-danger">{error}</p>}
      </Card>

      {compared.length === 2 && (
        <section aria-label={t("comparison")} className="mt-4">
          <h2 className="mb-2 text-[15px] font-semibold tracking-tight">{t("comparison")}</h2>
          <div className="grid items-start gap-4 xl:grid-cols-2">{compared.map(card)}</div>
        </section>
      )}
      <h2 className="mb-2 mt-6 text-[15px] font-semibold tracking-tight">{t("history")}</h2>
      {!runs ? <Skeleton className="h-32 w-full rounded-ax-xl" /> : !runs.length ? <Empty>{t("empty")}</Empty> : (
        <ul className="space-y-3">{runs.filter((r) => compared.length < 2 || !compare.includes(r.id)).map((r) => <li key={r.id}>{card(r)}</li>)}</ul>
      )}
    </section>
  );
}

function Result({ r, keyName, onChange, onFail, selected, onSelect }: {
  r: TestRun; keyName: (kind: string, key: string) => string; onChange: () => Promise<unknown>; onFail: (e: unknown) => void; selected: boolean; onSelect: () => void;
}) {
  const t = useTranslations("aiCenter.labTests");
  const tools = useTranslations("assistant.tools");
  const format = useFormatter();
  const [verdict, setVerdict] = useState(r.verdict ?? "");
  const [comment, setComment] = useState(r.comment);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const changed = r.setup.drafts.length + r.setup.documents.length;
  async function act(action: () => Promise<unknown>) {
    setBusy(true); setSaved(false);
    try { await action(); await onChange(); setSaved(true); } catch (e) { onFail(e); }
    setBusy(false);
  }
  return (
    <Card as="article" className="p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-ax-muted">
        <span className="rounded bg-ax-surface-3 px-1.5 py-0.5">{t(`audiences.${r.audience}`)}</span>
        <span className={`rounded px-1.5 py-0.5 font-medium ${changed ? "bg-ax-info/15 text-ax-info" : "bg-ax-surface-3"}`}>{t(changed ? "withChanges" : "asPublished")}</span>
        {r.publishedAt && <span className="rounded bg-ax-success/15 px-1.5 py-0.5 font-medium text-ax-success">{t("published")}</span>}
        <span className="ml-auto">{[r.person, format.dateTime(new Date(r.createdAt), { dateStyle: "short", timeStyle: "short" })].filter(Boolean).join(" · ")}</span>
      </div>
      <p className="mt-2 break-words font-medium">{r.question}</p>
      <p className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-ax bg-ax-bg p-3 text-ax-muted">{r.answer.replaceAll("**", "") || t("noAnswer")}</p>
      <details className="mt-2 text-xs">
        <summary className="cursor-pointer text-ax-accent">{t("why")}</summary>
        {changed > 0 && <p className="mt-2">{[...r.setup.drafts.map((d) => `${keyName(d.kind, d.key)} ${t("versionN", { n: d.version })}`), ...r.setup.documentTitles].join(", ")}</p>}
        {r.trace.triage && <p className="mt-2">{t("triage", { priority: r.trace.triage.priority, type: r.trace.triage.type, category: r.trace.triage.category ?? "—" })}</p>}
        <p className="mt-2 text-ax-muted">{r.trace.calls.length ? r.trace.calls.map((c) => (tools.has(c.name as "get_ticket") ? tools(c.name as "get_ticket") : c.name)).join(", ") : t("noTools")}</p>
        {r.trace.applied.length > 0 && <p className="mt-1 text-ax-muted">{t("applied", { list: r.trace.applied.join(", ") })}</p>}
        {r.trace.proposals.length > 0 && <p className="mt-1 text-ax-muted">{t("proposals", { n: r.trace.proposals.length })}</p>}
        <p className="mt-1 text-ax-muted">{t("engine", { model: r.model, seconds: Math.round(r.latencyMs / 1000), tokens: r.tokens })}</p>
      </details>
      <form className="mt-3 flex flex-wrap gap-2 border-t border-ax-border pt-3" onSubmit={(e) => { e.preventDefault(); void act(() => api.patch(`ai/center/lab/runs/${r.id}`, { verdict, comment })); }}>
        <select className={`${input} !w-auto`} aria-label={t("verdict")} required value={verdict} onChange={(e) => setVerdict(e.target.value as typeof verdict)}>
          <option value="" disabled>{t("verdict")}</option>
          {VERDICTS.map((v) => <option key={v} value={v}>{t(`verdicts.${v}`)}</option>)}
        </select>
        <input className={`${input} min-w-0 flex-1 basis-40`} aria-label={t("comment")} placeholder={t("comment")} maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} />
        <button className={ghostBtn} disabled={busy || !verdict}>{t("save")}</button>
        <button type="button" className={ghostBtn} aria-pressed={selected} onClick={onSelect}>{t(selected ? "unselect" : "select")}</button>
        {r.verdict === "correct" && changed > 0 && !r.publishedAt && (
          <button type="button" className={btn} disabled={busy} onClick={() => { if (window.confirm(t("confirmPublish"))) void act(() => api.post(`ai/center/lab/runs/${r.id}/publish`, {})); }}>{t("publish")}</button>
        )}
      </form>
      {saved && <p role="status" className="mt-2 text-xs text-ax-success">{t("saved")}</p>}
    </Card>
  );
}
