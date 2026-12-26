"use client";

import { CircleCheck, CircleSlash, CircleX, Headset, MessagesSquare } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Empty, ghostBtn, input } from "@/components/desk/ui";
import { Card, Skeleton } from "@/components/ui/primitives";
import { Link, usePathname, useRouter } from "@/i18n/navigation";
import { isSkill, RUN_FILTERS, SKILL_KEYS, type Run, type RunApproval, type RunDetail, type RunFilter, type Runs } from "@/lib/ai-center/api";
import { api } from "@/lib/desk/api";
import { Shell, useErrorLabel } from "./common";

const STATUS = {
  succeeded: { icon: CircleCheck, tone: "text-ax-success" },
  failed: { icon: CircleX, tone: "text-ax-danger" },
  refused: { icon: CircleSlash, tone: "text-ax-warning" },
} as const;

export function Activity() {
  const t = useTranslations("aiCenter");
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  // Os filtros moram no endereço: dá para voltar, recarregar e mandar o link.
  const rawSkill = params.get("skill") ?? "", rawStatus = params.get("status") ?? "";
  const skill = isSkill(rawSkill) ? rawSkill : "";
  const status = (RUN_FILTERS as readonly string[]).includes(rawStatus) ? (rawStatus as RunFilter) : "";
  const query = new URLSearchParams({ ...(skill && { skill }), ...(status && { status }) }).toString();
  const set = (key: "skill" | "status", value: string) => {
    const next = new URLSearchParams(query);
    if (value) next.set(key, value); else next.delete(key);
    router.replace(next.size ? `${pathname}?${next}` : pathname, { scroll: false });
  };
  return (
    <Shell>
      <div className="mb-4 flex flex-wrap gap-3">
        <label className="grid gap-1 text-xs text-ax-muted">{t("activity.skill")}
          <select className={`${input} text-ax-text`} value={skill} onChange={(e) => set("skill", e.target.value)}>
            <option value="">{t("activity.all")}</option>
            {SKILL_KEYS.map((k) => <option key={k} value={k}>{t(`skill.${k}.name`)}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-xs text-ax-muted">{t("activity.status")}
          <select className={`${input} text-ax-text`} value={status} onChange={(e) => set("status", e.target.value)}>
            <option value="">{t("activity.all")}</option>
            {RUN_FILTERS.map((k) => <option key={k} value={k}>{t(`runStatus.${k}`)}</option>)}
          </select>
        </label>
      </div>
      <RunList key={query} query={query} />
    </Shell>
  );
}

function RunList({ query }: { query: string }) {
  const t = useTranslations("aiCenter");
  const [items, setItems] = useState<Run[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const fetchPage = (before?: string) => api.get<Runs>(`ai/center/runs?${new URLSearchParams([...new URLSearchParams(query), ...(before ? [["before", before]] : [])])}`);

  useEffect(() => {
    let alive = true;
    api.get<Runs>(`ai/center/runs?${query}`).then((r) => { if (alive) { setItems(r.items); setNext(r.next); } }, () => alive && setFailed(true));
    return () => { alive = false; };
  }, [query]);

  async function more() {
    if (!next) return;
    setBusy(true); setFailed(false);
    try {
      const r = await fetchPage(next);
      setItems((p) => [...(p ?? []), ...r.items]); setNext(r.next);
    } catch { setFailed(true); } finally { setBusy(false); }
  }

  if (!items) return failed ? <Empty>{t("loadError")}</Empty> : <Skeleton className="h-64 w-full rounded-ax-xl" />;
  if (!items.length) return <Empty>{query ? t("activity.noMatch") : t("activity.empty")}</Empty>;
  return (
    <>
      <Card><ul className="divide-y divide-ax-border">{items.map((r) => <RunItem key={r.id} r={r} />)}</ul></Card>
      <p className="mt-3 text-xs text-ax-muted">{t("activity.private")}</p>
      {failed && <p role="alert" className="mt-3 text-sm text-ax-danger">{t("loadError")}</p>}
      {next && <div className="mt-4 text-center"><button type="button" className={ghostBtn} disabled={busy} onClick={more}>{t("activity.more")}</button></div>}
    </>
  );
}

function RunItem({ r }: { r: Run }) {
  const t = useTranslations("aiCenter");
  const format = useFormatter();
  const errorLabel = useErrorLabel();
  const S = STATUS[r.status];
  const ta = useTranslations("assistant.tools");
  const portal = r.kind === "portal_chat";
  const training = r.kind === "training_chat";
  const teaching = r.kind === "teach_chat";
  const chat = teaching || training || portal || r.kind === "assistant_chat";
  const toolName = (k: string) => (isSkill(k) ? t(`skill.${k}.name`) : ta.has(k as "other") ? ta(k as "other") : k);
  const Kind = chat ? MessagesSquare : Headset;
  const tokens = r.inputTokens + r.outputTokens;
  const shortId = r.id.slice(-8);
  return (
    <li className="flex gap-3 p-4">
      <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-ax bg-ax-surface-3 text-ax-muted"><Kind className="size-[18px]" /></span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm">
          <span className="font-medium">{chat ? t(teaching ? "activity.teachChat" : training ? "activity.trainingChat" : portal ? "activity.portalChat" : "activity.chat") : t(`skill.${r.kind === "article_draft" || r.kind === "flow_proposal" ? r.kind : "ticket_triage"}.name`)}</span>
          <span className={`inline-flex items-center gap-1 text-xs ${S.tone}`}><S.icon aria-hidden className="size-3.5" />{t(`runStatus.${r.status}`)}</span>
          {r.demo && <span className="rounded bg-ax-warning/15 px-1.5 py-0.5 text-[11px] font-medium text-ax-warning">{t("activity.demoTag")}</span>}
          <time dateTime={r.createdAt} className="text-xs text-ax-muted sm:ml-auto">{format.dateTime(new Date(r.createdAt), { dateStyle: "short", timeStyle: "short" })}</time>
        </div>
        {r.ticket && <Link href={`/tickets/${r.ticket.id}`} className="mt-1 block truncate text-sm text-ax-accent hover:underline">#{r.ticket.number} {r.ticket.subject}</Link>}
        {r.tools.length > 0 && <p className="mt-1 text-sm text-ax-muted">{t("activity.usedSkills", { list: format.list(r.tools.map(toolName)) })}</p>}
        {r.status !== "succeeded" && <p className="mt-1 text-sm text-ax-muted">{errorLabel(r.error)}</p>}
        {r.autoApplied && <p className="mt-1 text-sm text-ax-success">{t("activity.autoApplied")}</p>}
        {r.approvals.map((a, i) => <Decision key={i} a={a} />)}
        <Detail id={r.id} />
        <p className="mt-1.5 flex flex-wrap gap-x-3 text-xs text-ax-muted">
          <span>{r.requestedBy ? t("activity.by", { name: r.requestedBy }) : t("activity.automatic")}</span>
          {r.confidence != null && <span>{t("activity.confidence", { pct: format.number(r.confidence, { style: "percent", maximumFractionDigits: 0 }) })}</span>}
          {tokens > 0 && <span className="tabular-nums">{t("activity.tokensSplit", { input: r.inputTokens, output: r.outputTokens })}</span>}
          <span className="tabular-nums">{t("seconds", { n: r.latencyMs / 1000 })}</span>
          <span title={r.promptVersion}>{r.model}</span>
          <span title={r.id} className="font-mono">{t("activity.id", { id: shortId })}</span>
        </p>
      </div>
    </li>
  );
}

/** Carrega só quando alguém abre. O texto das conversas não vem. */
function Detail({ id }: { id: string }) {
  const t = useTranslations("aiCenter.activity.detail");
  const format = useFormatter();
  const [data, setData] = useState<RunDetail | null>(null);
  const [failed, setFailed] = useState(false);
  const load = () => { if (!data) api.get<RunDetail>(`ai/center/runs/${id}`).then((d) => { setData(d); setFailed(false); }, () => setFailed(true)); };
  return (
    <details className="mt-1 text-sm" onToggle={(e) => e.currentTarget.open && load()}>
      <summary className="w-fit cursor-pointer text-xs text-ax-accent">{t("open")}</summary>
      {failed ? <p role="alert" className="mt-1 text-ax-danger">{t("error")}</p> : data && (
        <div className="mt-2 space-y-2 rounded-ax border border-ax-border p-3">
          <p className="text-xs text-ax-muted">{t("prompt", { version: data.promptVersion, provider: data.provider })}</p>
          {data.output && <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words text-xs">{JSON.stringify(data.output, null, 2)}</pre>}
          {!!data.proposals.length && <p className="text-xs">{t("proposals", { n: data.proposals.length })}</p>}
          {data.feedback && <p className="text-xs">{t(data.feedback.helped ? "helped" : "notHelped")}{data.feedback.correction ? ` ${data.feedback.correction}` : ""}</p>}
          <ol className="space-y-1 text-xs text-ax-muted">
            {data.events.map((e, n) => (
              <li key={n}><time dateTime={e.createdAt}>{format.dateTime(new Date(e.createdAt), { timeStyle: "medium" })}</time> · <span className="font-mono">{e.action}</span> · {e.actor ?? t(`actor.${e.actorType}`)}</li>
            ))}
          </ol>
        </div>
      )}
    </details>
  );
}

const ACTIONS: Record<string, "triage" | "create" | "update" | "reply"> = { "ticket.apply_triage": "triage", "assistant.create_ticket": "create", "assistant.update_ticket": "update",
  "portal.create_ticket": "create", "portal.reply": "reply" };
function Decision({ a }: { a: RunApproval }) {
  const t = useTranslations("aiCenter");
  const tone = a.status === "approved" ? "text-ax-success" : a.status === "pending" ? "text-ax-warning" : "text-ax-muted";
  return (
    <p className="mt-1 text-sm">
      <span className="text-ax-muted">{t(`actions.${ACTIONS[a.action] ?? "other"}`)}</span>{" "}
      <span className={tone}>{a.decidedBy && (a.status === "approved" || a.status === "rejected") ? t(`decision.${a.status}By`, { name: a.decidedBy }) : t(`decision.${a.status}`)}</span>
    </p>
  );
}
