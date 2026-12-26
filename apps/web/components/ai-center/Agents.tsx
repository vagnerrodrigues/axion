"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { btn, Empty, ghostBtn, input } from "@/components/desk/ui";
import { Card, Skeleton } from "@/components/ui/primitives";
import { Link } from "@/i18n/navigation";
import type { Agent, Agents as Data } from "@/lib/ai-center/api";
import { api, ApiError } from "@/lib/desk/api";
import { useLoad } from "./common";

const MODULES = ["staff", "portal", "triage"] as const;

/** Especialistas: instruções que só entram quando o assunto bate. Não liberam nada que a IA não podia. */
export function Agents() {
  const t = useTranslations("aiCenter.agents");
  const tc = useTranslations("aiCenter");
  const { data, failed, reload } = useLoad<Data>("ai/center/agents");
  const [editing, setEditing] = useState<Agent | "new" | null>(null);
  const done = () => { setEditing(null); reload(); };
  return (
    <section aria-labelledby="agents" className="mt-8">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="agents" className="min-w-0 flex-1 text-[15px] font-semibold">{t("title")}</h2>
        {data && data.items.length < data.max && !editing && <button type="button" className={btn} onClick={() => setEditing("new")}>{t("add")}</button>}
      </div>
      <p className="mb-3 mt-1 max-w-3xl text-xs text-ax-muted">{t("lead")} <Link href="/ai/lab" className="text-ax-accent hover:underline">{t("test")}</Link></p>
      {editing && <Form key={editing === "new" ? "new" : editing.id} agent={editing === "new" ? null : editing} onDone={done} onCancel={() => setEditing(null)} />}
      {failed ? <Empty>{tc("loadError")}</Empty> : !data ? <Skeleton className="h-24 w-full rounded-ax-xl" />
        : !data.items.length ? (!editing && <Empty>{t("none")}</Empty>) : (
          <ul className="space-y-3">
            {data.items.map((a) => (
              <li key={a.id}><Item a={a} onEdit={() => setEditing(a)} onChanged={reload} /></li>
            ))}
          </ul>
        )}
    </section>
  );
}

function Item({ a, onEdit, onChanged }: { a: Agent; onEdit: () => void; onChanged: () => void }) {
  const t = useTranslations("aiCenter.agents");
  const [failed, setFailed] = useState(false);
  const act = (p: Promise<unknown>) => { setFailed(false); p.then(onChanged, () => setFailed(true)); };
  return (
    <Card as="article" className="p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="min-w-0 flex-1 text-sm font-semibold">{a.name}</h3>
        <span className={`text-xs ${a.active ? "text-ax-success" : "text-ax-muted"}`}>{t(a.active ? "on" : "off")}</span>
      </div>
      <p className="mt-1 text-xs text-ax-muted">{a.modules.map((m) => t(`modules.${m}`)).join(" · ")} — {a.keywords.join(", ")}</p>
      <p className="mt-2 line-clamp-3 whitespace-pre-wrap text-sm">{a.instructions}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className={ghostBtn} onClick={onEdit}>{t("edit")}</button>
        <button type="button" className={ghostBtn} onClick={() => act(api.patch(`ai/center/agents/${a.id}`, { active: !a.active }))}>{t(a.active ? "disable" : "enable")}</button>
        <button type="button" className={ghostBtn} onClick={() => { if (window.confirm(t("confirmRemove", { name: a.name }))) act(api.del(`ai/center/agents/${a.id}`)); }}>{t("remove")}</button>
      </div>
      {failed && <p role="alert" className="mt-2 text-sm text-ax-danger">{t("error")}</p>}
    </Card>
  );
}

function Form({ agent, onDone, onCancel }: { agent: Agent | null; onDone: () => void; onCancel: () => void }) {
  const t = useTranslations("aiCenter.agents");
  const [modules, setModules] = useState<Agent["modules"]>(agent?.modules ?? ["staff", "portal"]);
  const [error, setError] = useState<"duplicate" | "invalid" | null>(null);

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body = {
      name: String(f.get("name")), instructions: String(f.get("instructions")), modules,
      keywords: String(f.get("keywords")).split(",").map((k) => k.trim()).filter(Boolean),
    };
    try {
      await (agent ? api.patch(`ai/center/agents/${agent.id}`, body) : api.post("ai/center/agents", body));
      onDone();
    } catch (err) { setError(err instanceof ApiError && err.status === 409 ? "duplicate" : "invalid"); }
  }

  return (
    <Card className="mb-3 p-4">
      <form onSubmit={save} className="grid gap-3 text-sm">
        <label className="grid gap-1">{t("name")}<input name="name" required maxLength={60} defaultValue={agent?.name} className={input} /></label>
        <label className="grid gap-1">{t("keywords")}<input name="keywords" required defaultValue={agent?.keywords.join(", ")} placeholder={t("keywordsHint")} className={input} /></label>
        <label className="grid gap-1">{t("instructions")}<textarea name="instructions" required maxLength={1500} rows={4} defaultValue={agent?.instructions} className={input} /></label>
        <fieldset className="flex flex-wrap gap-4">
          <legend className="mb-1">{t("where")}</legend>
          {MODULES.map((m) => (
            <label key={m} className="inline-flex items-center gap-2">
              <input type="checkbox" checked={modules.includes(m)} onChange={(e) => setModules(e.target.checked ? [...modules, m] : modules.filter((x) => x !== m))} />{t(`modules.${m}`)}
            </label>
          ))}
        </fieldset>
        {error && <p role="alert" className="text-ax-danger">{t(error)}</p>}
        <div className="flex gap-2">
          <button type="submit" className={btn} disabled={!modules.length}>{t("save")}</button>
          <button type="button" className={ghostBtn} onClick={onCancel}>{t("cancel")}</button>
        </div>
      </form>
    </Card>
  );
}
