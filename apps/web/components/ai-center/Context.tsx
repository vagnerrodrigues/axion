"use client";

import { FlaskConical } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { btn, Empty, ghostBtn, input } from "@/components/desk/ui";
import { Card, Skeleton } from "@/components/ui/primitives";
import { Link } from "@/i18n/navigation";
import { api, ApiError } from "@/lib/desk/api";
import { Shell, TrainingTabs, useLoad } from "./common";

const FIELDS = ["erp", "addons", "glossary", "about", "internal"] as const;
type Fields = Record<(typeof FIELDS)[number], string>;
interface Version { id: string; data: Partial<Fields>; createdAt: string; person: string | null }

/** O que a organização conta à IA sobre o próprio ambiente. Vai em toda conversa. */
export function Context() {
  const t = useTranslations("aiCenter.context");
  const { data, failed } = useLoad<Fields & { budget: number }>("ai/center/context");
  return (
    <Shell>
      <TrainingTabs />
      <p className="mb-4 max-w-3xl text-sm text-ax-muted">{t("lead")}</p>
      {failed ? <Empty>{t("loadError")}</Empty> : !data ? <Skeleton className="h-64 w-full rounded-ax-xl" /> : <Editor initial={data} budget={data.budget} />}
    </Shell>
  );
}

function Editor({ initial, budget }: { initial: Fields; budget: number }) {
  const t = useTranslations("aiCenter.context");
  const [values, setValues] = useState<Fields>(() => Object.fromEntries(FIELDS.map((f) => [f, initial[f]])) as Fields);
  const [state, setState] = useState<"saved" | "limit" | "saveError" | null>(null);
  const [busy, setBusy] = useState(false);
  const [versions, setVersions] = useState<Version[]>([]);
  const format = useFormatter();
  const history = useCallback(() => api.get<Version[]>("ai/center/context/versions").then(setVersions, () => {}), []);
  useEffect(() => { void history(); }, [history]);
  const used = FIELDS.reduce((n, f) => n + values[f].trim().length, 0);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setState(null);
    try {
      await api.put("ai/center/context", values);
      setState("saved");
      void history();
    } catch (err) {
      setState(err instanceof ApiError && err.status === 400 && used > budget ? "limit" : "saveError");
    }
    setBusy(false);
  }

  return (
    <div className="grid max-w-3xl gap-4">
    <Card className="p-5">
      <form onSubmit={save} className="grid gap-4">
        {FIELDS.map((f) => (
          <label key={f} className="grid gap-1">
            <span className="text-sm font-semibold">{t(`fields.${f}.label`)}</span>
            <span className="text-xs text-ax-muted">{t(`fields.${f}.help`)}</span>
            <textarea className={`${input} ${f === "addons" ? "min-h-40" : "min-h-24"}`} maxLength={budget} placeholder={t(`fields.${f}.hint`)} value={values[f]}
              onChange={(e) => { setValues((v) => ({ ...v, [f]: e.target.value })); setState(null); }} />
          </label>
        ))}
        <p className={`text-xs ${used > budget ? "text-ax-danger" : "text-ax-muted"}`}>{t("used", { used, budget })}</p>
        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" className={`${btn} inline-flex items-center gap-1.5`} disabled={busy || used > budget}>{t("save")}</button>
          <Link href="/ai/lab" className={`${ghostBtn} inline-flex items-center gap-1.5`}><FlaskConical aria-hidden className="size-4" />{t("test")}</Link>
          {state && <p role="status" className={`text-sm ${state === "saved" ? "text-ax-success" : "text-ax-danger"}`}>{t(state)}</p>}
        </div>
      </form>
    </Card>
    {versions.length > 0 && (
      <Card className="p-5">
        <h2 className="mb-2 text-sm font-semibold">{t("history")}</h2>
        <ul className="divide-y divide-ax-border text-sm">
          {versions.map((v) => (
            <li key={v.id} className="flex items-center justify-between gap-3 py-2">
              <span className="text-ax-muted">{format.dateTime(new Date(v.createdAt), { dateStyle: "short", timeStyle: "short" })} · {v.person}</span>
              {/* Volta para o editor; só vale depois de salvar. */}
              <button type="button" className={`${ghostBtn} inline-flex items-center gap-1.5`} onClick={() => { setValues(Object.fromEntries(FIELDS.map((f) => [f, v.data[f] ?? ""])) as Fields); setState(null); }}>{t("restore")}</button>
            </li>
          ))}
        </ul>
      </Card>
    )}
    </div>
  );
}
