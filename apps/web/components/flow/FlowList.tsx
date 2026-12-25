"use client";

import { ArrowRight, Plus, Workflow, X } from "lucide-react";
import { useFormatter, useLocale, useNow, useTranslations } from "next-intl";
import { useState } from "react";
import { useMe } from "@/components/desk/AppShell";
import { btn, card, ghostBtn } from "@/components/desk/ui";
import { EmptyState, Skeleton } from "@/components/ui/primitives";
import { Link, useRouter } from "@/i18n/navigation";
import { api } from "@/lib/desk/api";
import { canManageFlows, flowBase, type FlowKind, type FlowRow, type FlowTemplate } from "@/lib/flow";
import { FlowStatusPill, Pending, Shell, useActionError, useResource, useTriggerLabel } from "./common";

export function FlowList() {
  const t = useTranslations("flow.list");
  const me = useMe();
  const manage = canManageFlows(me.role) && !me.support;
  const { data, error } = useResource<FlowRow[]>("flows?kind=automation", 30_000);
  const [creating, setCreating] = useState(false);
  return (
    <Shell actions={manage && !creating && (
      <button type="button" className={`${btn} inline-flex items-center gap-2`} onClick={() => setCreating(true)}><Plus aria-hidden className="size-4" />{t("new")}</button>
    )}>
      {creating && <TemplatePicker kind="automation" onClose={() => setCreating(false)} />}
      {!data ? <Pending error={error} /> : data.length === 0 ? (
        !creating && <div className={card}><EmptyState icon={Workflow} title={t("empty")} body={t(manage ? "emptyManager" : "emptyStaff")} /></div>
      ) : <ul className="grid gap-3">{data.map((f) => <FlowItem key={f.id} f={f} />)}</ul>}
    </Shell>
  );
}

export function FlowItem({ f }: { f: FlowRow }) {
  const t = useTranslations("flow.list");
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const trigger = useTriggerLabel();
  return (
    <li>
      <Link href={`${flowBase(f.kind)}/${f.id}`} className={`${card} group flex flex-wrap items-center gap-x-6 gap-y-3 p-5 transition-colors duration-200 hover:border-ax-border-strong hover:bg-ax-surface-2`}>
        <div className="min-w-[16rem] flex-1">
          <p className="flex flex-wrap items-center gap-2.5 font-medium">{f.name}<FlowStatusPill s={f.status} /></p>
          <p className="mt-1 text-sm text-ax-muted">{f.triggerType ? trigger(f.triggerType) : t("neverPublished")}{f.version ? ` · ${t("version", { n: f.version })}` : ""}</p>
          {f.description && <p className="mt-1 line-clamp-2 text-sm text-ax-muted">{f.description}</p>}
        </div>
        <dl className="flex gap-6 text-sm">
          <Count label={t("running")} n={f.running} /><Count label={t("failed")} n={f.failed} bad /><Count label={t("completed")} n={f.completed} />
        </dl>
        <p className="w-32 text-xs text-ax-muted">{f.lastRunAt ? t("lastRun", { when: format.relativeTime(new Date(f.lastRunAt), now) }) : t("noRuns")}</p>
        <ArrowRight aria-hidden className="hidden size-4 text-ax-subtle transition-transform group-hover:translate-x-0.5 sm:block" />
      </Link>
    </li>
  );
}

function Count({ label, n, bad }: { label: string; n: number; bad?: boolean }) {
  return <div className="flex flex-col-reverse"><dt className="text-xs text-ax-muted">{label}</dt><dd className={`text-lg font-semibold tabular-nums ${bad && n ? "text-ax-danger" : ""}`}>{n}</dd></div>;
}

/** Todo fluxo nasce de um modelo pronto, no idioma de quem cria, e fica em rascunho até publicar. */
export function TemplatePicker({ kind, onClose }: { kind: FlowKind; onClose: () => void }) {
  const t = useTranslations("flow.list");
  const locale = useLocale();
  const router = useRouter();
  const errorText = useActionError();
  const { data, error } = useResource<FlowTemplate[]>(`flows/templates?kind=${kind}&locale=${locale}`);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  async function create(key: string) {
    setBusy(key); setErr(null);
    try { router.push(`${flowBase(kind)}/${(await api.post<{ id: string }>("flows", { template: key, locale })).id}/edit`); }
    catch (e) { setErr(errorText(e)); setBusy(null); }
  }
  return (
    <section className={`${card} mb-6 p-5`} aria-labelledby="flow-templates">
      <div className="mb-4 flex items-start justify-between gap-4">
        <div><h2 id="flow-templates" className="font-semibold">{t("pick")}</h2><p className="mt-1 text-sm text-ax-muted">{t(kind === "process" ? "pickLeadProcess" : "pickLead")}</p></div>
        <button type="button" className={`${ghostBtn} p-2`} onClick={onClose} aria-label={t("close")}><X aria-hidden className="size-4" /></button>
      </div>
      {error && <p role="alert" className="text-sm text-ax-danger">{errorText(null)}</p>}
      {!data && !error && <Skeleton className="h-40 w-full" />}
      <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {data?.map((x) => (
          <li key={x.key}>
            <button type="button" disabled={!!busy} aria-busy={busy === x.key} onClick={() => create(x.key)}
              className="h-full w-full rounded-ax-lg border border-ax-border bg-ax-bg p-4 text-left transition-colors hover:border-ax-accent/60 disabled:opacity-50">
              <span className="block text-sm font-medium">{x.name}</span><span className="mt-1 block text-sm text-ax-muted">{x.description}</span>
            </button>
          </li>
        ))}
      </ul>
      {err && <p role="alert" className="mt-3 text-sm text-ax-danger">{err}</p>}
    </section>
  );
}
