"use client";

import { ArrowLeft, ArrowRight, CheckCheck, ClipboardList, Database, EyeOff, PencilRuler, Plus, Rocket, Save, TriangleAlert, Workflow, X } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { useMe } from "@/components/desk/AppShell";
import { Segmented, Toasts, useToasts } from "@/components/desk/ticket/parts";
import { btn, card, Empty, ghostBtn, input, Page } from "@/components/desk/ui";
import { Pill } from "@/components/itsm/common";
import { EmptyState, Skeleton } from "@/components/ui/primitives";
import { Link, useRouter } from "@/i18n/navigation";
import { api, type Person, type Team } from "@/lib/desk/api";
import { canManageFlows, type FlowIssue } from "@/lib/flow";
import { TASK_ROLES, tidyField, UNIQUE_TYPES } from "@/lib/flow-editor";
import type { FormInfo, FormRow, FormSpec, FormStatus, FormTemplate } from "@/lib/forms";
import { IssueText, Pending, Shell, useActionError, useResource } from "../common";
import { FormDesigner } from "./FormDesigner";
import { FormFields } from "./FormFields";

const TONE = { draft: "neutral", active: "ok", archived: "neutral" } as const;
export function FormStatusPill({ s }: { s: FormStatus }) {
  const t = useTranslations("flow.forms.status");
  return <Pill k={TONE[s]}>{t(s)}</Pill>;
}

/** Biblioteca: a equipe preenche; a gestão também cria e publica. */
export function FormsPage() {
  const t = useTranslations("flow.forms");
  const me = useMe();
  const manage = canManageFlows(me.role) && !me.support;
  const [archived, setArchived] = useState(false);
  const { data, error, reload } = useResource<FormRow[]>(archived ? "forms?archived=true" : "forms", 30_000);
  const [creating, setCreating] = useState(false);
  const [q, setQ] = useState("");
  const { toasts, push } = useToasts();
  const errorText = useActionError();
  const words = q.trim().toLowerCase();
  const rows = (data ?? []).filter((f) => !words || `${f.name} ${f.description ?? ""}`.toLowerCase().includes(words));
  const restore = (id: string) => api.post(`forms/${id}/restore`, {}).then(() => push("success", t("restored")), (e) => push("error", errorText(e))).then(reload);
  return (
    <Shell actions={manage && !creating && <button type="button" className={`${btn} inline-flex items-center gap-2`} onClick={() => setCreating(true)}><Plus aria-hidden className="size-4" />{t("new")}</button>}>
      {creating && <Templates onClose={() => setCreating(false)} />}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        {manage && <Segmented size="sm" label={t("show")} value={archived ? "archived" : "current"} onChange={(v) => setArchived(v === "archived")} options={[{ value: "current", label: t("current") }, { value: "archived", label: t("archivedTab") }]} />}
        {(data?.length ?? 0) > 5 && <input type="search" className={`${input} w-full sm:w-72`} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("searchForms")} aria-label={t("searchForms")} />}
      </div>
      {!data ? <Pending error={error} /> : !data.length ? (archived ? <Empty>{t("noArchived")}</Empty> : !creating && <div className={card}><EmptyState icon={ClipboardList} title={t("empty")} body={t(manage ? "emptyManager" : "emptyStaff")} /></div>)
        : !rows.length ? <Empty>{t("noMatch")}</Empty>
        : <ul className="grid gap-3">{rows.map((f) => <FormItem key={f.id} f={f} onRestore={manage && f.status === "archived" ? () => restore(f.id) : undefined} canFill={!me.support} />)}</ul>}
      <Toasts toasts={toasts} />
    </Shell>
  );
}

function FormItem({ f, onRestore, canFill }: { f: FormRow; onRestore?: () => void; canFill: boolean }) {
  const t = useTranslations("flow.forms");
  const live = f.status === "active";
  return (
    <li className={`${card} flex flex-wrap items-center gap-x-6 gap-y-3 p-5`}>
      <div className="min-w-[14rem] flex-1">
        <h2 className="flex flex-wrap items-center gap-2.5 font-medium">{f.status === "archived" ? f.name : <Link className="hover:text-ax-accent" href={f.status === "draft" ? `/forms/${f.id}/edit` : `/forms/${f.id}`}>{f.name}</Link>}{!live && <FormStatusPill s={f.status} />}{live && f.hasUnpublishedChanges && <Pill k="warn">{t("unpublished")}</Pill>}</h2>
        {f.description && <p className="mt-1 line-clamp-2 text-sm text-ax-muted">{f.description}</p>}
        <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ax-muted"><span>{t("fieldCount", { n: f.fields })}</span>
          {f.keepRecords && <span className="inline-flex items-center gap-1.5"><Database aria-hidden className="size-3.5" />{t("registry")}</span>}{live && !f.keepRecords && <span className="inline-flex items-center gap-1.5"><Workflow aria-hidden className="size-3.5" />{t("inProcesses")}</span>}{f.approval && <span className="inline-flex items-center gap-1.5"><CheckCheck aria-hidden className="size-3.5" />{t("withApproval")}</span>}{f.restricted && <span className="inline-flex items-center gap-1.5"><EyeOff aria-hidden className="size-3.5" />{t("restrictedTag")}</span>}</p>
      </div>
      {live && f.keepRecords && <dl className="flex gap-6 text-sm"><Count label={t("recordsLabel")} n={f.records} />{f.approval && <Count label={t("pendingLabel")} n={f.pending} />}</dl>}
      <div className="flex gap-2">
        {live && f.keepRecords && canFill && <Link href={`/forms/${f.id}/new`} className={btn}>{t("fill")}</Link>}
        {onRestore ? <button type="button" className={ghostBtn} onClick={onRestore}>{t("restore")}</button>
          : f.status !== "archived" && <Link href={f.status === "draft" ? `/forms/${f.id}/edit` : `/forms/${f.id}`} className={`${ghostBtn} inline-flex items-center gap-2`}>{t(f.status === "draft" ? "continueDraft" : "open")}<ArrowRight aria-hidden className="size-4" /></Link>}
      </div>
    </li>
  );
}
const Count = ({ label, n }: { label: string; n: number }) => <div className="flex flex-col-reverse"><dt className="text-xs text-ax-muted">{label}</dt><dd className="text-lg font-semibold tabular-nums">{n}</dd></div>;

function Templates({ onClose }: { onClose: () => void }) {
  const t = useTranslations("flow.forms");
  const locale = useLocale();
  const router = useRouter();
  const errorText = useActionError();
  const { data, error } = useResource<FormTemplate[]>(`forms/templates?locale=${locale}`);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  async function create(key: string) {
    setBusy(key); setErr(null);
    try { router.push(`/forms/${(await api.post<{ id: string }>("forms", { template: key, locale })).id}/edit`); }
    catch (e) { setErr(errorText(e)); setBusy(null); }
  }
  return (
    <section className={`${card} mb-6 p-5`} aria-labelledby="form-templates">
      <div className="mb-4 flex items-start justify-between gap-4"><div><h2 id="form-templates" className="font-semibold">{t("pick")}</h2><p className="mt-1 text-sm text-ax-muted">{t("pickLead")}</p></div>
        <button type="button" className={`${ghostBtn} p-2`} onClick={onClose} aria-label={t("close")}><X aria-hidden className="size-4" /></button></div>
      {error && <p role="alert" className="text-sm text-ax-danger">{errorText(null)}</p>}
      {!data && !error && <Skeleton className="h-32 w-full" />}
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{data?.map((x) => (
        <li key={x.key}><button type="button" disabled={!!busy} aria-busy={busy === x.key} onClick={() => create(x.key)} className="h-full w-full rounded-ax-lg border border-ax-border bg-ax-bg p-4 text-left transition-colors hover:border-ax-accent/60 disabled:opacity-50">
          <span className="block text-sm font-medium">{x.key === "blank" ? t("blank") : x.name}</span><span className="mt-1 block text-sm text-ax-muted">{x.key === "blank" ? t("blankHint") : x.description}</span></button></li>))}</ul>
      {err && <p role="alert" className="mt-3 text-sm text-ax-danger">{err}</p>}
    </section>
  );
}

/** Formulário publicado que não guarda registros: os dois jeitos de colocar em uso. */
export function UseForm({ f, onKeep }: { f: FormInfo; onKeep?: () => void }) {
  const t = useTranslations("flow.forms.use");
  const locale = useLocale();
  const router = useRouter();
  const errorText = useActionError();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function process() {
    setBusy(true); setError(null);
    try { router.push(`/processes/${(await api.post<{ id: string }>("flows", { formId: f.id, locale })).id}/edit`); } catch (e) { setError(errorText(e)); setBusy(false); }
  }
  const processes = f.usedBy?.filter((u) => u.kind === "flow") ?? [];
  const box = "flex flex-col items-start gap-3 rounded-ax-lg border border-ax-border bg-ax-bg p-4";
  return (
    <section className={`${card} mb-6 p-5 text-sm`}>
      <h2 className="font-semibold">{t("title")}</h2>{!processes.length && <p className="mt-1 text-ax-muted">{t("lead")}</p>}
      <div className="mt-4 grid gap-3 md:grid-cols-2">
        <div className={box}><h3 className="font-medium">{t("process")}</h3><p className="flex-1 text-ax-muted">{t("processHint")}</p>
          {processes.length > 0 && <p className="text-ax-muted">{t("already")} {processes.map((u, i) => <span key={u.id}>{i > 0 && ", "}<Link className="text-ax-accent hover:underline" href={`/processes/${u.id}`}>{u.name}</Link></span>)}</p>}
          <button type="button" className={`${processes.length ? ghostBtn : btn} inline-flex items-center gap-2`} disabled={busy} onClick={process}><Workflow aria-hidden className="size-4" />{t("processAction")}</button></div>
        <div className={box}><h3 className="font-medium">{t("keep")}</h3><p className="flex-1 text-ax-muted">{t("keepHint")}</p>
          {onKeep ? <button type="button" className={`${ghostBtn} inline-flex items-center gap-2`} onClick={onKeep}><Database aria-hidden className="size-4" />{t("keepAction")}</button>
            : <Link href={`/forms/${f.id}/edit`} className={`${ghostBtn} inline-flex items-center gap-2`}><Database aria-hidden className="size-4" />{t("keepAction")}</Link>}</div>
      </div>
      <p role="alert" className="mt-3 text-ax-danger empty:hidden">{error}</p>
    </section>
  );
}

// ---------- Desenhar e configurar ----------
export function FormEditor({ id }: { id: string }) {
  const t = useTranslations("flow.forms");
  const me = useMe();
  const { data, error, reload } = useResource<FormInfo>(`forms/${id}`);
  if (!canManageFlows(me.role) || me.support) return <Page title={t("title")}><Empty>{t("forbidden")}</Empty></Page>;
  if (!data) return <Page title={t("title")}><Pending error={error} /></Page>;
  return <Editor key={data.rev} f={data} reload={reload} />;
}

type Draft = { name: string; description: string; spec: FormSpec };
function Editor({ f, reload }: { f: FormInfo; reload: () => Promise<unknown> }) {
  const t = useTranslations("flow.forms");
  const router = useRouter();
  const locale = useLocale();
  const errorText = useActionError();
  const { toasts, push } = useToasts();
  const saved: Draft = { name: f.name, description: f.description ?? "", spec: f.draft! };
  const [d, setD] = useState<Draft>(saved);
  const [open, setOpen] = useState(!f.draft!.fields.length && f.status === "draft");
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<FlowIssue[] | null>(null);
  const dirty = JSON.stringify(d) !== JSON.stringify(saved);
  const set = (p: Partial<FormSpec>) => setD((x) => ({ ...x, spec: { ...x.spec, ...p } }));
  const issues = found ?? (dirty ? [] : f.issues ?? []);
  useEffect(() => {
    if (!dirty) return;
    const stop = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener("beforeunload", stop);
    return () => removeEventListener("beforeunload", stop);
  }, [dirty]);

  const save = () => api.patch<{ rev: number; issues: FlowIssue[] }>(`forms/${f.id}`, { rev: f.rev, name: d.name.trim(), description: d.description.trim() || null, spec: d.spec });
  async function act(publish: boolean) {
    setBusy(true); setFound(null);
    try {
      const r = dirty ? await save() : { rev: f.rev, issues: f.issues ?? [] };
      if (!publish || r.issues.length) { push(publish ? "error" : "success", t(publish ? "fixFirst" : "saved")); await reload(); }
      else { await api.post(`forms/${f.id}/publish`, { rev: r.rev, locale }); router.push(`/forms/${f.id}`); }
    } catch (e) {
      const list = (e as { body?: { issues?: FlowIssue[] } }).body?.issues;
      if (list?.length) setFound(list);
      push("error", errorText(e));
      if (dirty && publish) await reload();
    }
    setBusy(false);
  }
  async function archive() {
    if (!confirm(t("archiveConfirm", { name: f.name }))) return;
    try { await api.del(`forms/${f.id}`); router.push("/forms"); } catch (e) { push("error", errorText(e)); }
  }
  const usable = d.spec.fields.filter((x) => (UNIQUE_TYPES as readonly string[]).includes(x.type));
  return (
    <Page title={<span className="flex flex-wrap items-center gap-3">{f.name}<FormStatusPill s={f.status} /></span>} actions={<>
      <button type="button" className={`${ghostBtn} inline-flex items-center gap-2`} disabled={busy || !dirty || !d.name.trim()} onClick={() => act(false)}><Save aria-hidden className="size-4" />{t("save")}</button>
      <button type="button" className={`${btn} inline-flex items-center gap-2`} disabled={busy || !d.name.trim() || !d.spec.fields.length || (!dirty && f.status === "active" && !f.hasUnpublishedChanges)} onClick={() => act(true)}><Rocket aria-hidden className="size-4" />{t("publish")}</button></>}>
      <Link href={f.status === "active" ? `/forms/${f.id}` : "/forms"} onClick={(e) => { if (dirty && !confirm(t("leaveConfirm"))) e.preventDefault(); }} className="-mt-3 mb-5 inline-flex items-center gap-1.5 text-sm text-ax-muted hover:text-ax-text"><ArrowLeft aria-hidden className="size-4" />{t(f.status === "active" ? "backForm" : "back")}</Link>
      <p role="status" className="mb-5 text-sm text-ax-muted">{t(dirty ? "stateDirty" : f.status !== "active" ? "stateDraft" : f.hasUnpublishedChanges ? "stateSaved" : "stateLive", { n: f.version ?? 0 })}</p>
      {issues.length > 0 && <section role="alert" className="mb-6 rounded-ax border border-ax-warning/40 bg-ax-warning/10 px-4 py-3 text-sm"><p className="flex items-center gap-2 font-medium"><TriangleAlert aria-hidden className="size-4 text-ax-warning" />{t("missing")}</p>
        <ul className="mt-2 list-disc space-y-1 pl-9">{issues.map((i, n) => <li key={n}><IssueText i={i} /></li>)}</ul></section>}
      {f.status === "active" && !dirty && !d.spec.keepRecords && <UseForm f={f} onKeep={() => { set({ keepRecords: true }); push("success", t("use.keepNext")); }} />}
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <section className={`${card} min-w-0 p-5 sm:p-6`}>
          <header className="mb-5 flex flex-wrap items-center justify-between gap-3"><h2 className="font-semibold">{t("fieldsTitle")}</h2><button type="button" className={`${d.spec.fields.length ? ghostBtn : btn} inline-flex items-center gap-2`} onClick={() => setOpen(true)}><PencilRuler aria-hidden className="size-4" />{t(d.spec.fields.length ? "editFields" : "addFields")}</button></header>
          {d.spec.fields.length ? <div inert><FormFields fields={d.spec.fields} value={Object.fromEntries(d.spec.fields.filter((x) => x.type === "table").map((x) => [x.key, [{}]]))} set={() => {}} errors={new Map()} currency={f.currency} disabled /></div> : <p className="text-sm text-ax-muted">{t("noFields")}</p>}
        </section>
        <div className="grid gap-6">
          <section className={`${card} grid gap-4 p-5 text-sm`}>
            <h2 className="font-semibold">{t("settings")}</h2>
            <label className="grid gap-1">{t("name")}<input className={input} value={d.name} maxLength={160} onChange={(e) => setD({ ...d, name: e.target.value })} /></label>
            <label className="grid gap-1">{t("description")}<textarea className={`${input} min-h-20`} value={d.description} maxLength={2000} onChange={(e) => setD({ ...d, description: e.target.value })} /></label>
            <Toggle label={t("keepRecords")} hint={t("keepRecordsHint")} checked={d.spec.keepRecords} onChange={(v) => set({ keepRecords: v, ...(v ? {} : { approver: undefined, dueHours: undefined, uniqueKey: undefined, restricted: false }) })} />
            {d.spec.keepRecords && <>
              <Approver value={d.spec.approver} onChange={(approver) => set({ approver, ...(approver ? {} : { dueHours: undefined }) })} />
              {d.spec.approver && <label className="grid gap-1">{t("dueHours")}<input type="number" min={1} max={720} className={input} value={d.spec.dueHours ?? ""} placeholder={t("noDue")} onChange={(e) => { const n = Math.floor(e.target.valueAsNumber); set({ dueHours: n > 0 ? Math.min(720, n) : undefined }); }} /></label>}
              <label className="grid gap-1">{t("unique")}<select className={input} value={d.spec.uniqueKey ?? ""} onChange={(e) => set({ uniqueKey: e.target.value || undefined })}><option value="">{t("uniqueNone")}</option>{usable.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select><span className="text-xs text-ax-muted">{t("uniqueHint")}</span></label>
              <Toggle label={t("restricted")} hint={t("restrictedHint")} checked={d.spec.restricted} onChange={(restricted) => set({ restricted })} />
            </>}
          </section>
          {!!f.usedBy?.length && <section className={`${card} p-5 text-sm`}><h2 className="font-semibold">{t("usedBy")}</h2><p className="mt-1 text-xs text-ax-muted">{t("usedByHint")}</p>
            <ul className="mt-3 grid gap-1.5">{f.usedBy.map((u) => <li key={u.id}><Link className="text-ax-accent hover:underline" href={u.kind === "flow" ? `/processes/${u.id}` : `/forms/${u.id}`}>{u.name}</Link> <span className="text-xs text-ax-muted">{t(`kinds.${u.kind}`)}</span></li>)}</ul></section>}
          <Versions f={f} />
          <button type="button" className="justify-self-start text-sm text-ax-danger hover:underline" onClick={archive}>{t("archive")}</button>
        </div>
      </div>
      {open && <FormDesigner title={t("designerTitle", { name: d.name })} initial={d.spec.fields} others={[]} onClose={() => setOpen(false)}
        onSave={(fields) => set({ fields: fields.map(tidyField), uniqueKey: fields.some((x) => x.key === d.spec.uniqueKey) ? d.spec.uniqueKey : undefined })} />}
      <Toasts toasts={toasts} />
    </Page>
  );
}

const Toggle = ({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (v: boolean) => void }) => (
  <label className="flex items-start gap-2.5"><input type="checkbox" className="mt-0.5 size-4 accent-ax-accent" checked={checked} onChange={(e) => onChange(e.target.checked)} /><span><span className="block font-medium">{label}</span><span className="mt-0.5 block text-xs text-ax-muted">{hint}</span></span></label>
);

function Approver({ value, onChange }: { value?: string; onChange: (v: string | undefined) => void }) {
  const t = useTranslations("flow.forms");
  const te = useTranslations("flow.editor");
  const tr = useTranslations("app.roles");
  const people = useResource<Person[]>("people").data;
  const teams = useResource<Team[]>("teams").data;
  const options = [...TASK_ROLES.map((r) => ({ value: r as string, label: te("person.anyRole", { role: tr(r) }) })), ...(teams ?? []).map((x) => ({ value: `team:${x.id}`, label: te("person.team", { name: x.name }) })),
    ...(people ?? []).filter((p) => p.role !== "requester").map((p) => ({ value: p.identityId, label: p.name }))];
  return <label className="grid gap-1">{t("approver")}<select className={input} value={value ?? ""} onChange={(e) => onChange(e.target.value || undefined)}><option value="">{t("noApproval")}</option>
    {value && !options.some((o) => o.value === value) && <option value={value}>{people && teams ? te("gone") : "…"}</option>}{options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select><span className="text-xs text-ax-muted">{t("approverHint")}</span></label>;
}

function Versions({ f }: { f: FormInfo }) {
  const t = useTranslations("flow.detail");
  const format = useFormatter();
  if (!f.versions?.length) return null;
  return <section className={`${card} p-5`}><h2 className="font-semibold">{t("versions")}</h2><ul className="mt-3 max-h-64 space-y-3 overflow-y-auto text-sm">{f.versions.map((v) => (
    <li key={v.version}><p>{t("version", { n: v.version })}{v.version === f.version && <span className="text-ax-success"> · {t("current")}</span>}</p><p className="text-xs text-ax-muted">{format.dateTime(new Date(v.publishedAt), { dateStyle: "short", timeStyle: "short" })}{v.publishedBy && ` · ${v.publishedBy}`}</p></li>))}</ul></section>;
}
