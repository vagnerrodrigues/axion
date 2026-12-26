"use client";

import { ThumbsDown, ThumbsUp } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { btn, Empty, ghostBtn, input } from "@/components/desk/ui";
import { Card, Skeleton } from "@/components/ui/primitives";
import { isSkill, SKILL_KEYS, type Evaluations, type FeedbackItem, type Period } from "@/lib/ai-center/api";
import { api } from "@/lib/desk/api";
import { PeriodPicker, Shell, useLoad, usePercent } from "./common";
import { GuidanceForm } from "./GuidanceForm";

type Filter = "module" | "skill" | "company" | "user" | "model";
type Filters = Partial<Record<Filter, string>>;
const RESULTS = ["pending", "all", "helped", "notHelped"] as const;
const VERDICT_KEYS = ["correct", "partial", "incorrect", "inappropriate", "review"] as const;

export function Feedback() {
  const t = useTranslations("aiCenter.feedback");
  const tc = useTranslations("aiCenter");
  const [result, setResult] = useState<(typeof RESULTS)[number]>("pending");
  const [days, setDays] = useState<Period>(30);
  const [filters, setFilters] = useState<Filters>({});
  const query = new URLSearchParams({ result, days: String(days), ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v)) }).toString();
  const { data, failed, reload } = useLoad<Evaluations>(`ai/center/evaluations?${query}`);
  const select = (key: Filter, options: [string, string][]) => (
    <label className="grid gap-1 text-xs text-ax-muted">{t(`by.${key}`)}
      <select name={key} className={`${input} max-w-52 text-ax-text`} value={filters[key] ?? ""} onChange={(e) => setFilters({ ...filters, [key]: e.target.value })}>
        <option value="">{t("any")}</option>
        {options.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
      </select>
    </label>
  );
  const skillName = (k: string) => (isSkill(k) ? tc(`skill.${k}.name`) : k);
  return (
    <Shell actions={<PeriodPicker value={days} onChange={setDays} />}>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        {select("module", [["staff", t("staff")], ["portal", t("portal")]])}
        {select("skill", SKILL_KEYS.map((k) => [k, skillName(k)]))}
        {data && <>
          {select("company", data.options.companies.map((c) => [c.id, c.name]))}
          {select("user", data.options.users.map((u) => [u.id, u.name]))}
          {select("model", data.options.models.map((m) => [m, m]))}
        </>}
      </div>
      {failed ? <Empty>{tc("loadError")}</Empty> : !data ? <Skeleton className="h-48 w-full rounded-ax-xl" /> : (
        <>
          <Indicators data={data} skillName={skillName} />
          <div role="group" aria-label={t("filter")} className="mb-4 flex w-fit max-w-full overflow-x-auto rounded-ax-sm border border-ax-border p-0.5">
            {RESULTS.map((r) => (
              <button key={r} type="button" aria-pressed={r === result} onClick={() => setResult(r)}
                className={`h-7 whitespace-nowrap rounded-[6px] px-2.5 text-xs font-medium ${r === result ? "bg-ax-surface-3 text-ax-text" : "text-ax-muted hover:text-ax-text"}`}>{t(r)}</button>
            ))}
          </div>
          {!data.items.length ? <Empty>{t(result === "pending" ? "emptyPending" : "empty")}</Empty>
            : <ul className="space-y-3">{data.items.map((f) => <li key={f.id}><Item f={f} onChanged={reload} /></li>)}</ul>}
        </>
      )}
    </Shell>
  );
}

/** Indicadores só do que foi avaliado: "ajudou" é a opinião de quem perguntou, não precisão medida. */
function Indicators({ data, skillName }: { data: Evaluations; skillName: (k: string) => string }) {
  const t = useTranslations("aiCenter.feedback");
  const tv = useTranslations("aiCenter.labTests.verdicts");
  const format = useFormatter();
  const percent = usePercent();
  const { helped, notHelped, pending } = data.summary;
  const rows = (title: string, items: { key: string; label: string; helped: number; notHelped: number }[]) => !!items.length && (
    <div>
      <h3 className="mb-1.5 text-xs font-medium text-ax-muted">{title}</h3>
      <ul className="space-y-1 text-sm">
        {items.map((r) => (
          <li key={r.key} className="flex justify-between gap-3">
            <span className="min-w-0 truncate">{r.label}</span>
            <span className="flex-none tabular-nums text-ax-muted">{t("ratio", { pct: percent(r.helped, r.helped + r.notHelped), n: r.helped + r.notHelped })}</span>
          </li>
        ))}
      </ul>
    </div>
  );
  const lab = VERDICT_KEYS.filter((v) => data.lab[v]);
  return (
    <Card className="mb-4 p-5">
      <p className="text-sm tabular-nums">{t("summary", { helped, notHelped, pending })} · <strong>{percent(helped, helped + notHelped)}</strong></p>
      <p className="mt-1 text-xs text-ax-muted">{t("method", { n: helped + notHelped })}</p>
      <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {rows(t("weekly"), data.weekly.map((w) => ({ key: w.week, label: t("weekOf", { day: format.dateTime(new Date(w.week), { dateStyle: "short" }) }), ...w })))}
        {rows(t("by.model"), data.byModel.map((m) => ({ ...m, key: m.key ?? "", label: m.key ?? "—" })))}
        {rows(t("by.skill"), data.bySkill.map((s) => ({ ...s, label: skillName(s.key) })))}
      </div>
      {!!lab.length && <p className="mt-4 text-xs text-ax-muted">{t("labResults")} {format.list(lab.map((v) => `${tv(v)}: ${data.lab[v]}`))}</p>}
    </Card>
  );
}

function Item({ f, onChanged }: { f: FeedbackItem & { company?: string | null; model?: string | null }; onChanged: () => void }) {
  const t = useTranslations("aiCenter.feedback");
  const format = useFormatter();
  const [teaching, setTeaching] = useState(false);
  const [failed, setFailed] = useState(false);
  const Icon = f.helped ? ThumbsUp : ThumbsDown;
  const reviewed = () => { setFailed(false); api.post(`ai/center/feedback/${f.id}/reviewed`, {}).then(onChanged, () => setFailed(true)); };
  return (
    <Card as="article" className="p-5">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm">
        <span className={`inline-flex items-center gap-1.5 font-medium ${f.helped ? "text-ax-success" : "text-ax-warning"}`}><Icon aria-hidden className="size-4" />{t(f.helped ? "helped" : "notHelped")}</span>
        <span className="text-xs text-ax-muted">{[f.person ?? "—", f.company, t(f.audience), f.model].filter(Boolean).join(" · ")}</span>
        <time dateTime={f.createdAt} className="text-xs text-ax-muted sm:ml-auto">{format.dateTime(new Date(f.createdAt), { dateStyle: "short", timeStyle: "short" })}</time>
      </div>
      <dl className="mt-3 grid gap-2 text-sm">
        <Text label={t("question")} value={f.question} />
        <Text label={t("answer")} value={f.answer.replaceAll("**", "")} />
        {f.correction && <Text label={t("correction")} value={f.correction} strong />}
      </dl>
      {teaching ? (
        <div className="mt-4 border-t border-ax-border pt-4">
          <GuidanceForm feedbackId={f.id} initial={{ title: f.question.slice(0, 120), content: f.correction ?? "", audience: f.audience, active: true }}
            onSaved={() => { setTeaching(false); onChanged(); }} onCancel={() => setTeaching(false)} />
        </div>
      ) : !f.helped && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" className={btn} onClick={() => setTeaching(true)}>{t("teach")}</button>
          {f.reviewedAt ? <span className="text-xs text-ax-muted">{t("done")}</span> : <button type="button" className={ghostBtn} onClick={reviewed}>{t("dismiss")}</button>}
        </div>
      )}
      {failed && <p role="alert" className="mt-2 text-sm text-ax-danger">{t("error")}</p>}
    </Card>
  );
}

function Text({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div>
      <dt className="text-xs text-ax-muted">{label}</dt>
      <dd className={`max-h-48 overflow-y-auto whitespace-pre-wrap break-words ${strong ? "font-medium" : ""}`}>{value}</dd>
    </div>
  );
}
