"use client";

import { ArrowLeft, ChartNoAxesColumn, ClipboardPen, Pause, PencilRuler, Play, Rocket, TriangleAlert } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState, type FormEvent } from "react";
import { useMe } from "@/components/desk/AppShell";
import { btn, card, ghostBtn, input, Page } from "@/components/desk/ui";
import { Toasts, useToasts } from "@/components/desk/ticket/parts";
import { Link, useRouter } from "@/i18n/navigation";
import { api } from "@/lib/desk/api";
import { canManageFlows, canSeeInsights, flowBase, type Flow, type FlowIssue } from "@/lib/flow";
import { FlowDiagram } from "./FlowDiagram";
import { AccessPanel, PublicLink } from "./AccessPanel";
import { HookPanel } from "./HookPanel";
import { FlowStatusPill, Pending, useActionError, useResource, useTriggerLabel } from "./common";
import { RunList } from "./Runs";

export function FlowDetail({ id }: { id: string }) {
  const t = useTranslations("flow.detail");
  const me = useMe();
  const router = useRouter();
  const trigger = useTriggerLabel();
  const errorText = useActionError();
  const { data: f, error, reload } = useResource<Flow>(`flows/${id}`);
  const { toasts, push } = useToasts();
  const [busy, setBusy] = useState(false);
  if (!f) return <Page title={t("title")}><Pending error={error} /></Page>;
  const base = flowBase(f.kind);
  const process = f.kind === "process";
  const manage = canManageFlows(me.role) && !me.support && f.status !== "archived" && !f.formId; // o formulário mantém o processo dele

  /** Toda ação relê o fluxo: outra pessoa pode ter mexido, e a API confere a revisão. */
  async function act(fn: () => Promise<unknown>, ok: string) {
    setBusy(true);
    let done = false;
    try { await fn(); push("success", ok); done = true; } catch (e) { push("error", errorText(e)); }
    await reload(); setBusy(false);
    return done;
  }
  async function archive() {
    if (!confirm(t("archiveConfirm", { name: f!.name }))) return;
    if (await act(() => api.del(`flows/${id}`), t("archived"))) router.push(base);
  }
  const canPublish = f.issues.length === 0 && (f.status === "draft" || f.hasUnpublishedChanges);
  return (
    <Page title={<span className="flex flex-wrap items-center gap-3">{f.name}<FlowStatusPill s={f.status} /></span>}
      actions={<>{process && f.status === "active" && !me.support && <Link href={f.formId ? `/forms/${f.formId}/new` : `/processes/${id}/start`} className={`${btn} inline-flex items-center gap-2`}><ClipboardPen aria-hidden className="size-4" />{t("start")}</Link>}{process && f.status !== "draft" && canSeeInsights(me.role) && <Link href={`/flows/runs?view=panel&flowId=${id}`} className={`${ghostBtn} inline-flex items-center gap-2`}><ChartNoAxesColumn aria-hidden className="size-4" />{t("insights")}</Link>}{process && f.status === "active" && canManageFlows(me.role) && !me.support && <PublicLink flowId={id} linkKey={f.linkKey} />}{manage && <>
        <Link href={`${base}/${id}/edit`} className={`${ghostBtn} inline-flex items-center gap-2`}><PencilRuler aria-hidden className="size-4" />{t(process ? "editProcess" : "edit")}</Link>
        {f.status === "active" && <button type="button" className={`${ghostBtn} inline-flex items-center gap-2`} disabled={busy} onClick={() => act(() => api.post(`flows/${id}/pause`, {}), t("paused"))}><Pause aria-hidden className="size-4" />{t("pause")}</button>}
        {f.status === "paused" && <button type="button" className={`${ghostBtn} inline-flex items-center gap-2`} disabled={busy} onClick={() => act(() => api.post(`flows/${id}/resume`, {}), t("resumed"))}><Play aria-hidden className="size-4" />{t("resume")}</button>}
        {(f.status === "draft" || f.hasUnpublishedChanges) && <button type="button" className={`${btn} inline-flex items-center gap-2`} disabled={busy || !canPublish} onClick={() => act(() => api.post(`flows/${id}/publish`, { rev: f.rev }), t("published"))}><Rocket aria-hidden className="size-4" />{t("publish")}</button>}
      </>}</>}>
      <Link href={base} className="-mt-3 mb-5 inline-flex items-center gap-1.5 text-sm text-ax-muted hover:text-ax-text"><ArrowLeft aria-hidden className="size-4" />{t(process ? "backProcesses" : "back")}</Link>
      <p className="mb-5 text-sm text-ax-muted">
        {f.status === "draft" ? t("draftHint") : t(f.status === "paused" ? "pausedHint" : process ? "startedByPerson" : "runsWhen", { trigger: trigger(f.triggerType), n: f.version ?? 0 })}
        {f.status !== "draft" && f.hasUnpublishedChanges && ` ${t("unpublished")}`}
      </p>
      {f.formId && <p className="mb-6 rounded-ax border border-ax-info/40 bg-ax-info/10 px-4 py-3 text-sm">{t("managedByForm")} <Link className="text-ax-accent hover:underline" href={`/forms/${f.formId}`}>{t("openForm")}</Link></p>}
      {f.usedBy.length > 0 && <p className="mb-6 text-sm text-ax-muted">{t("usedBy")} {f.usedBy.map((x, i) => <span key={x.id}>{i > 0 && ", "}<Link className="text-ax-accent hover:underline" href={`/processes/${x.id}`}>{x.name}</Link></span>)}</p>}
      {f.issues.length > 0 && <Issues issues={f.issues} xml={f.draftXml} />}
      {canManageFlows(me.role) && f.draftXml.includes('axion:trigger="webhook.received"') && <HookPanel flowId={id} active={f.status === "active" && f.triggerType === "webhook.received"} readOnly={!manage} busy={busy} act={act} />}
      {process && f.version != null && f.status !== "archived" && canManageFlows(me.role) && <AccessPanel flowId={id} readOnly={!!me.support} onChange={reload} />}
      <section className={`${card} mb-6 p-3`}><FlowDiagram xml={f.draftXml} label={t("drawingLabel", { name: f.name })} /></section>
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <section><h2 className="mb-3 font-semibold">{t(process ? "cases" : "runs")}</h2><RunList query={`flowId=${id}&limit=20`} hideFlow /></section>
        <div className="grid gap-6">
          <About key={f.rev} f={f} manage={manage} busy={busy} onSave={(b) => act(() => api.patch(`flows/${id}`, { rev: f.rev, ...b }), t("saved"))} onArchive={archive} />
          <Versions f={f} manage={manage} busy={busy} onRestore={(v) => act(() => api.post(`flows/${id}/versions/${v}/restore`, {}), t("restored", { n: v }))} />
        </div>
      </div>
      <Toasts toasts={toasts} />
    </Page>
  );
}

/** Nome do elemento no desenho, para o problema apontar a etapa e não um id. */
function nodeName(xml: string, id: string) {
  const el = [...new DOMParser().parseFromString(xml, "application/xml").getElementsByTagName("*")].find((x) => x.getAttribute("id") === id);
  return el?.getAttribute("name") || id;
}

export function Issues({ issues, xml }: { issues: FlowIssue[]; xml: string }) {
  const t = useTranslations("flow.issues");
  return (
    <section role="alert" className="mb-6 rounded-ax border border-ax-warning/40 bg-ax-warning/10 px-4 py-3 text-sm">
      <p className="flex items-center gap-2 font-medium"><TriangleAlert aria-hidden className="size-4 text-ax-warning" />{t("title", { n: issues.length })}</p>
      <ul className="mt-2 list-disc space-y-1 pl-9">
        {issues.map((i, n) => <li key={n}>{i.nodeId && <strong className="font-medium">{nodeName(xml, i.nodeId)}: </strong>}{t.has(i.code as "other") ? t(i.code as "other", { detail: i.detail ?? "" }) : t("other", { detail: i.detail ?? i.code })}</li>)}
      </ul>
    </section>
  );
}

function About({ f, manage, busy, onSave, onArchive }: { f: Flow; manage: boolean; busy: boolean; onSave: (b: { name: string; description: string | null }) => void; onArchive: () => void }) {
  const t = useTranslations("flow.detail");
  const [name, setName] = useState(f.name);
  const [description, setDescription] = useState(f.description ?? "");
  if (!manage) return f.description ? <section className={`${card} p-5 text-sm text-ax-muted`}>{f.description}</section> : null;
  const dirty = name.trim() !== f.name || description.trim() !== (f.description ?? "");
  return (
    <form className={`${card} grid gap-4 p-5 text-sm`} onSubmit={(e: FormEvent) => { e.preventDefault(); onSave({ name: name.trim(), description: description.trim() || null }); }}>
      <label className="grid gap-1">{t("name")}<input className={input} value={name} onChange={(e) => setName(e.target.value)} maxLength={160} required /></label>
      <label className="grid gap-1">{t("description")}<textarea className={`${input} min-h-24`} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} /></label>
      <div className="flex justify-between gap-2">
        <button type="submit" className={ghostBtn} disabled={busy || !dirty || !name.trim()}>{t("save")}</button>
        <button type="button" className="px-2 text-sm text-ax-danger hover:underline disabled:opacity-50" disabled={busy} onClick={onArchive}>{t("archive")}</button>
      </div>
    </form>
  );
}

function Versions({ f, manage, busy, onRestore }: { f: Flow; manage: boolean; busy: boolean; onRestore: (v: number) => void }) {
  const t = useTranslations("flow.detail");
  const format = useFormatter();
  if (!f.versions.length) return null;
  return (
    <section className={`${card} p-5`}>
      <h2 className="font-semibold">{t("versions")}</h2>
      <ul className="mt-3 space-y-3 text-sm">
        {f.versions.map((v) => (
          <li key={v.id} className="flex items-start justify-between gap-3">
            <div><p>{t("version", { n: v.version })}{v.version === f.version && <span className="text-ax-success"> · {t("current")}</span>}</p>
              <p className="text-xs text-ax-muted">{format.dateTime(new Date(v.publishedAt), { dateStyle: "short", timeStyle: "short" })}{v.publishedBy && ` · ${v.publishedBy}`}</p></div>
            {manage && v.version !== f.version && <button type="button" className="text-xs text-ax-accent hover:underline disabled:opacity-50" disabled={busy} onClick={() => onRestore(v.version)}>{t("restore")}</button>}
          </li>
        ))}
      </ul>
    </section>
  );
}
