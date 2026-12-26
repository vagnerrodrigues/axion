"use client";

import { Check, Minus } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { useMe } from "@/components/desk/AppShell";
import { Empty, ghostBtn } from "@/components/desk/ui";
import { Card, Skeleton } from "@/components/ui/primitives";
import { Link } from "@/i18n/navigation";
import type { Change, Governance as Data } from "@/lib/ai-center/api";
import { api } from "@/lib/desk/api";
import { Shell } from "./common";

/** Espelha as travas da API (tenant.guard, kb e team). Muda lá, muda aqui. */
const ROLES = ["admin", "manager", "coordinator", "technician", "requester"] as const;
const PERMISSIONS = [
  ["center", ["admin", "manager"]], ["rules", ["admin", "manager"]], ["publish", ["admin", "manager", "coordinator"]],
  ["approve", ["admin", "manager", "coordinator", "technician"]], ["settings", ["admin"]], ["chat", ROLES],
] as const;
const PROMPTS = ["assistant", "portal", "triage", "article", "flow"] as const;
const ACTIONS = ["ai.guidance_created", "ai.guidance_updated", "ai.guidance_deleted", "ai.guidance_restored", "ai.feedback_reviewed", "ai.context_saved",
  "kb.article_created", "kb.article_updated",
  "ai.lab_published", "ai.agent_created", "ai.agent_updated", "ai.agent_deleted", "ai.recommendation_approved", "ai.recommendation_rejected", "ai.recommendation_postponed", "ai.recommendation_task", "ai.recommendation_forwarded", "ai.recommendation_reopened",
  "ai.behavior_published", "ai.behavior_drafted", "ai.skill_published", "ai.skill_drafted",
  "ai.example_created", "ai.example_updated", "ai.example_restored", "ai.example_deleted",
  "kb.document_uploaded", "kb.document_replaced", "kb.document_refreshed", "kb.document_updated", "kb.document_published", "kb.document_unpublished", "kb.document_restored", "kb.document_deleted", "tenant.updated", "platform.tenant_updated"] as const;
const FIELDS = ["tone", "formality", "detail", "language", "emoji", "instructions", "enabled", "managersOnly", "title", "content", "audience", "active", "assistantName", "aiTriageMode", "aiPortalDailyRuns", "voicePronunciations"] as const;

export function Governance() {
  const t = useTranslations("aiCenter.governance");
  const tc = useTranslations("aiCenter");
  const me = useMe();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<"load" | "restore" | null>(null);
  const load = useCallback(() => api.get<Data>("ai/center/governance").then((d) => setData(d), () => setError("load")), []);
  useEffect(() => { void load(); }, [load]);
  async function restore(c: Change) {
    if (!window.confirm(t("confirmRestore", { title: c.subject ?? "" }))) return;
    setError(null);
    try { await api.post(`ai/center/governance/restore/${c.id}`, {}); await load(); }
    catch { setError("restore"); }
  }
  if (!data) return <Shell>{error ? <Empty>{tc("loadError")}</Empty> : <Skeleton className="h-64 w-full rounded-ax-xl" />}</Shell>;
  const p = data.production;
  const limit = (n: number | null) => (n === null ? t("noLimit") : String(n));
  return (
    <Shell>
      <p className="mb-4 max-w-3xl text-sm text-ax-muted">{t("lead")}</p>
      <Card className="p-5">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="flex-1 text-[15px] font-semibold tracking-tight">{t("production")}</h2>
          {me.role === "admin" && <Link href="/settings" className="text-xs text-ax-accent hover:underline">{t("settings")}</Link>}
        </div>
        <dl className="mt-3 grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2">
          <Row label={t("model")} value={p.model ?? "—"} />
          <Row label={t("module")} value={t(p.moduleEnabled ? "on" : "off")} />
          <Row label={t("assistantName")} value={p.assistantName ?? "—"} />
          <Row label={t("triage")} value={t(`triageModes.${p.triageMode}`)} />
          <Row label={t("rules")} value={t("rulesValue", p.rules)} />
          <Row label={t("dailyRuns")} value={limit(p.dailyRuns)} />
          <Row label={t("portalRuns")} value={limit(p.portalDailyRuns)} />
        </dl>
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer text-ax-muted">{t("versions")}</summary>
          <dl className="mt-2 grid gap-1.5 sm:grid-cols-2">{PROMPTS.map((k) => <Row key={k} label={t(`prompts.${k}`)} value={p.prompts[k]} />)}</dl>
        </details>
      </Card>

      <Card className="mt-4 overflow-x-auto p-5">
        <h2 className="text-[15px] font-semibold tracking-tight">{t("permissions")}</h2>
        <table className="mt-3 w-full min-w-[34rem] text-sm">
          <thead><tr className="text-xs text-ax-muted"><th className="pb-2 text-left font-medium">{t("action")}</th>{ROLES.map((r) => <th key={r} className="px-2 pb-2 font-medium">{t(`roles.${r}`)}</th>)}</tr></thead>
          <tbody className="divide-y divide-ax-border">
            {PERMISSIONS.map(([key, allowed]) => (
              <tr key={key}>
                <th scope="row" className="py-2 pr-3 text-left font-normal">{t(`can.${key}`)}</th>
                {ROLES.map((r) => {
                  const ok = (allowed as readonly string[]).includes(r);
                  return <td key={r} className="px-2 py-2 text-center">{ok ? <Check role="img" aria-label={t("yes")} className="mx-auto size-4 text-ax-success" /> : <Minus role="img" aria-label={t("no")} className="mx-auto size-4 text-ax-subtle" />}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <Card className="mt-4 p-5">
        <h2 className="text-[15px] font-semibold tracking-tight">{t("history")}</h2>
        <p className="mt-0.5 text-xs text-ax-muted">{t("historyHint")}</p>
        {error === "restore" && <p role="alert" className="mt-2 text-sm text-ax-danger">{t("restoreError")}</p>}
        {!data.history.length ? <p className="mt-4 text-sm text-ax-muted">{t("noHistory")}</p> : (
          <ul className="mt-3 divide-y divide-ax-border">{data.history.map((c) => <Entry key={c.id} c={c} onRestore={me.role === "admin" || me.role === "manager" ? restore : undefined} />)}</ul>
        )}
      </Card>
    </Shell>
  );
}

function Entry({ c, onRestore }: { c: Change; onRestore?: (c: Change) => void }) {
  const t = useTranslations("aiCenter.governance");
  const format = useFormatter();
  const action = (ACTIONS as readonly string[]).includes(c.action) ? t(`actions.${c.action.replace(".", "_") as "ai_guidance_created"}`) : c.action;
  const value = (v: unknown) => (v === null || v === undefined || v === "" ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v));
  const keys = FIELDS.filter((k) => (c.after && k in c.after) || (c.before && k in c.before)).filter((k) => !c.before || !c.after || value(c.before[k]) !== value(c.after[k]));
  return (
    <li className="py-3 text-sm">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="font-medium">{action}</span>
        {c.subject && <span className="min-w-0 truncate text-ax-muted">{c.subject}</span>}
        <span className="text-xs text-ax-muted sm:ml-auto">{c.actor ?? "—"} · {format.dateTime(new Date(c.createdAt), { dateStyle: "short", timeStyle: "short" })}</span>
      </div>
      {keys.length > 0 && (
        <details className="mt-1">
          <summary className="cursor-pointer text-xs text-ax-accent">{t("diff")}</summary>
          <dl className="mt-2 grid gap-2">
            {keys.map((k) => (
              <div key={k}>
                <dt className="text-xs text-ax-muted">{t(`fields.${k}`)}</dt>
                {c.before && <dd className="whitespace-pre-wrap break-words text-ax-muted line-through decoration-ax-subtle">{value(c.before[k])}</dd>}
                {c.after && <dd className="whitespace-pre-wrap break-words">{value(c.after[k])}</dd>}
              </div>
            ))}
          </dl>
          {c.restorable && onRestore && <button type="button" className={`${ghostBtn} mt-2`} onClick={() => onRestore(c)}>{t("restore")}</button>}
        </details>
      )}
    </li>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-ax-muted">{label}</dt>
      <dd className="truncate font-medium" title={value}>{value}</dd>
    </div>
  );
}
