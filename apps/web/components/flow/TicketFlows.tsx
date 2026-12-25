"use client";

import { Check, Play, Sparkles, Workflow, X } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { useMe } from "@/components/desk/AppShell";
import { fieldCls, Menu, primaryBtn, secondaryBtn } from "@/components/desk/ticket/parts";
import { Card, PanelHeader } from "@/components/ui/primitives";
import { api, type Category } from "@/lib/desk/api";
import { pathName } from "@/lib/desk/classification";
import { canManageFlows, flowApi, type FlowProposal, type FlowRow, type FlowTask, type Runs } from "@/lib/flow";
import { useActionError, useResource } from "./common";
import { RunItem } from "./Runs";
import { TaskCard } from "./Tasks";

/**
 * O Flow dentro do chamado: decisões que esperam alguém (proposta da IA e tarefas), execuções e o botão de
 * rodar um fluxo. Some quando o módulo está desligado ou não há nada a mostrar nem a rodar.
 */
export function TicketFlows({ ticketId, onChanged, notify }: { ticketId: string; onChanged: () => Promise<void>; notify: (tone: "success" | "error", text: string) => void }) {
  const t = useTranslations("flow.ticket");
  const me = useMe();
  const errorText = useActionError();
  const runs = useResource<Runs>(`flows/instances?ticketId=${ticketId}&limit=5`, 20_000);
  const tasks = useResource<FlowTask[]>(`flows/tasks?scope=all&ticketId=${ticketId}`, 20_000);
  const ai = useResource<{ flowProposals: FlowProposal[] }>(`tickets/${ticketId}/ai`, 20_000);
  const flows = useResource<FlowRow[]>("flows?kind=automation");
  const refresh = () => Promise.all([runs.reload(), tasks.reload(), ai.reload(), onChanged()]);
  if (!runs.data || !flows.data) return null;

  const manage = canManageFlows(me.role);
  const busy = new Set(runs.data.items.filter((r) => r.status === "running").map((r) => r.flowId));
  const runnable = me.support ? [] : flows.data.filter((f) => f.status === "active" && f.triggerType !== "webhook.received" && (f.triggerType === "manual" || manage));
  const proposals = ai.data?.flowProposals.filter((p) => p.status === "pending") ?? [];
  if (!runs.data.items.length && !tasks.data?.length && !proposals.length && !runnable.length) return null;
  async function run(f: FlowRow) {
    try { await flowApi.run(f.id, ticketId); notify("success", t("started", { name: f.name })); } catch (e) { notify("error", errorText(e)); }
    await refresh();
  }
  return (
    <Card className="p-5" aria-label={t("title")}>
      <PanelHeader icon={Workflow} title={t("title")} action={runnable.length > 0 && (
        <Menu label={t("run")} buttonClass={`${secondaryBtn} px-2.5 py-1.5 text-xs`} trigger={<><Play aria-hidden className="size-3.5" />{t("run")}</>}
          items={runnable.map((f) => ({ key: f.id, label: f.name, disabled: busy.has(f.id), hint: busy.has(f.id) ? t("running") : undefined, onSelect: () => { void run(f); } }))} />
      )} />
      <div className="mt-4 space-y-4">
        {proposals.map((p) => <Proposal key={p.id} p={p} readOnly={!!me.support} onDone={refresh} notify={notify} />)}
        {tasks.data?.map((x) => <div key={x.id} className="rounded-ax-lg border border-ax-border bg-ax-bg p-3.5"><TaskCard task={x} inTicket onDone={refresh} notify={notify} /></div>)}
        {runs.data.items.length > 0
          ? <ul className="-mx-5 -mb-5 divide-y divide-ax-border border-t border-ax-border">{runs.data.items.map((r) => <RunItem key={r.id} r={r} hideTicket />)}</ul>
          : <p className="text-xs text-ax-muted">{t("none")}</p>}
      </div>
    </Card>
  );
}

/** Proposta de uma etapa de IA. A resposta é editável e só vai ao cliente quando alguém aprova. */
function Proposal({ p, readOnly, onDone, notify }: { p: FlowProposal; readOnly: boolean; onDone: () => Promise<unknown>; notify: (tone: "success" | "error", text: string) => void }) {
  const t = useTranslations("flow.ticket");
  const tp = useTranslations("desk.priority");
  const tt = useTranslations("desk.ticket.types");
  const format = useFormatter();
  const errorText = useActionError();
  const { reply, changes, summary, rationale, confidence, flowName } = p.payload;
  const [text, setText] = useState(reply ?? "");
  const [busy, setBusy] = useState(false);
  const [category, setCategory] = useState<string | null>(null);
  useEffect(() => {
    if (!changes.categoryId) return;
    let alive = true;
    api.get<Category[]>("categories").then((c) => alive && setCategory(pathName(c, changes.categoryId) || null), () => {});
    return () => { alive = false; };
  }, [changes.categoryId]);
  async function decide(approve: boolean) {
    setBusy(true);
    try {
      await api.post(`ai/approvals/${p.id}/${approve ? "approve" : "reject"}`, approve && reply ? { reply: text.trim() } : {});
      notify("success", t(approve ? (reply ? "sent" : "applied") : "rejected"));
    } catch (e) { notify("error", errorText(e)); }
    await onDone(); setBusy(false);
  }
  const rows = [
    changes.priority && [t("priority"), tp(changes.priority)], changes.type && [t("type"), tt.has(changes.type as "incident") ? tt(changes.type as "incident") : changes.type],
    changes.categoryId && [t("category"), category ?? "…"],
  ].filter((x): x is [string, string] => !!x);
  return (
    <section className="rounded-ax-lg border border-dashed border-ax-accent/45 bg-ax-accent/[0.06] p-3.5 text-sm">
      <p className="flex items-center gap-1.5 text-xs font-semibold text-ax-accent"><Sparkles aria-hidden className="size-3.5" />{t("proposal", { name: flowName })}</p>
      <p className="mt-1.5">{summary}</p>
      <p className="mt-1 text-xs text-ax-muted">{rationale} {t("confidence", { pct: format.number(confidence, { style: "percent", maximumFractionDigits: 0 }) })}</p>
      {rows.length > 0 && <dl className="mt-3 space-y-1">{rows.map(([k, v]) => <div key={k} className="flex justify-between gap-3"><dt className="text-ax-muted">{k}</dt><dd className="font-medium">{v}</dd></div>)}</dl>}
      {reply && <label className="mt-3 grid gap-1 text-xs text-ax-muted">{t("reply")}
        <textarea className={`${fieldCls} min-h-32`} value={text} readOnly={readOnly} onChange={(e) => setText(e.target.value)} maxLength={50_000} /></label>}
      {!readOnly && (
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className={primaryBtn} disabled={busy || (!!reply && !text.trim())} onClick={() => decide(true)}><Check aria-hidden className="size-4" />{t(reply ? "approveSend" : "approve")}</button>
          <button type="button" className={secondaryBtn} disabled={busy} onClick={() => decide(false)}><X aria-hidden className="size-4" />{t("reject")}</button>
        </div>
      )}
    </section>
  );
}
