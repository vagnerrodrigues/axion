"use client";

import { Archive, ArchiveRestore, ArrowLeft, ClipboardPen, Clock3, Database, Download, Pencil, PencilRuler, Share2 } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { useMe } from "@/components/desk/AppShell";
import { Segmented, Toasts, useToasts } from "@/components/desk/ticket/parts";
import { btn, card, Empty, ghostBtn, input, Page } from "@/components/desk/ui";
import { EmptyState } from "@/components/ui/primitives";
import { Link, usePathname, useRouter } from "@/i18n/navigation";
import { api, type Role } from "@/lib/desk/api";
import type { FormField } from "@/lib/flow-editor";
import { formsApi, type FormInfo, type RecordDetail, type RecordList, type RecordRow } from "@/lib/forms";
import { Pending, useActionError, useResource } from "../common";
import { RunList } from "../Runs";
import { ChangesView, DataView, FormFields, useForm, useValue } from "./FormFields";
import { FormStatusPill, UseForm } from "./Library";

const back = "-mt-3 mb-5 inline-flex items-center gap-1.5 text-sm text-ax-muted hover:text-ax-text";
const TABS = ["records", "requests", "archived"] as const;
const SORTS = ["number", "title", "updated"] as const;

/** Um formulário publicado: os registros, os pedidos em aprovação e o botão de preencher. */
export function FormPage({ id }: { id: string }) {
  const t = useTranslations("flow.forms");
  const { data: f, error } = useResource<FormInfo>(`forms/${id}`);
  const me = useMe();
  if (!f) return <Page title={t("title")}><Link href="/forms" className={back}><ArrowLeft aria-hidden className="size-4" />{t("back")}</Link><Pending error={error} /></Page>;
  const design = f.can.design && !me.support;
  return (
    <Page title={<span className="flex flex-wrap items-center gap-3">{f.name}{f.status !== "active" && <FormStatusPill s={f.status} />}</span>} actions={<>
      {design && f.flowId && <Link href={`/processes/${f.flowId}`} className={`${ghostBtn} inline-flex items-center gap-2`}><Share2 aria-hidden className="size-4" />{t("openToClients")}</Link>}
      {design && <Link href={`/forms/${id}/edit`} className={`${ghostBtn} inline-flex items-center gap-2`}><PencilRuler aria-hidden className="size-4" />{t("editForm")}</Link>}
      {f.status === "active" && f.spec?.keepRecords && !me.support && <Link href={`/forms/${id}/new`} className={`${btn} inline-flex items-center gap-2`}><ClipboardPen aria-hidden className="size-4" />{t("fill")}</Link>}</>}>
      <Link href="/forms" className={back}><ArrowLeft aria-hidden className="size-4" />{t("back")}</Link>
      {f.description && <p className="mb-2 max-w-3xl text-sm text-ax-muted">{f.description}</p>}
      {f.spec?.approver && <p className="mb-5 text-sm text-ax-muted"><ApprovedBy f={f} /></p>}
      {f.status === "active" && f.spec?.keepRecords ? <Records f={f} /> : <>
        {f.spec && design ? <UseForm f={f} /> : <p className="mb-5 max-w-3xl text-sm text-ax-muted">{t(f.spec ? "libraryOnly" : "notPublished")}</p>}
        {f.spec && <section className={`${card} max-w-3xl p-5 sm:p-6`} inert><FormFields fields={f.spec.fields} value={{}} set={() => {}} errors={new Map()} currency={f.currency} disabled /></section>}</>}
    </Page>
  );
}
function ApprovedBy({ f }: { f: FormInfo }) {
  const t = useTranslations("flow.forms");
  const tr = useTranslations("app.roles");
  return <>{t("approvedBy", { name: f.approverName ?? tr(f.spec!.approver as Role) })}</>;
}

function Records({ f }: { f: FormInfo }) {
  const t = useTranslations("flow.forms");
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const pickOf = <T extends string>(list: readonly T[], v: string | null) => list.find((x) => x === v) ?? list[0]!;
  const tab = pickOf(TABS, params.get("tab"));
  const sort = pickOf(SORTS, params.get("sort"));
  const q = params.get("q")?.slice(0, 100) ?? "";
  const page = Math.max(1, Math.floor(Number(params.get("page"))) || 1);
  const wait = useRef<ReturnType<typeof setTimeout>>(undefined);
  const go = (p: Record<string, string>) => {
    const next = new URLSearchParams(params);
    if (!("page" in p)) next.delete("page");
    for (const [k, v] of Object.entries(p)) if (v) next.set(k, v); else next.delete(k);
    router.replace(next.size ? `${pathname}?${next}` : pathname, { scroll: false });
  };
  const locale = useLocale();
  const status = tab === "archived" ? "archived" : "active";
  const tabs = TABS.filter((x) => x !== "requests" || f.flowId);
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Segmented size="sm" label={t("show")} value={tab} onChange={(v) => go({ tab: v === "records" ? "" : v })} options={tabs.map((x) => ({ value: x, label: t(`tabs.${x}`) }))} />
        {tab !== "requests" && <>
          <input type="search" className={`${input} w-full sm:w-72`} defaultValue={q} maxLength={100} placeholder={t("searchRecords")} aria-label={t("searchRecords")} onChange={(e) => { const v = e.target.value.trim(); clearTimeout(wait.current); wait.current = setTimeout(() => go({ q: v }), 350); }} />
          <select className={`${input} sm:w-52`} aria-label={t("sort")} value={sort} onChange={(e) => go({ sort: e.target.value })}>{SORTS.map((s) => <option key={s} value={s}>{t(`sorts.${s}`)}</option>)}</select>
          {f.can.export && <a href={formsApi.exportUrl(f.id, new URLSearchParams({ status, locale, ...(q && { q }) }))} className={`${ghostBtn} ml-auto inline-flex items-center gap-2`}><Download aria-hidden className="size-4" />{t("export")}</a>}</>}
      </div>
      {tab === "requests" ? <RunList query={`kind=process&flowId=${f.flowId}`} hideFlow /> : <Rows key={status} path={`forms/${f.id}/records?${new URLSearchParams({ status, sort, page: String(page), limit: "25", ...(q && { q }) })}`} searching={!!q} archived={status === "archived"} onPage={(n) => go({ page: n > 1 ? String(n) : "" })} />}
    </>
  );
}

/** Tipos que cabem numa célula da lista. */
const CELL = ["text", "number", "money", "date", "select", "boolean", "person", "client", "record"];
function Rows({ path, searching, archived, onPage }: { path: string; searching: boolean; archived: boolean; onPage: (n: number) => void }) {
  const t = useTranslations("flow.forms");
  const { data, error } = useResource<RecordList>(path, 30_000);
  if (!data) return <Pending error={error} />;
  if (!data.items.length) return searching || archived || data.page > 1 ? <Empty>{t(archived && !searching ? "noArchivedRecords" : "noMatch")}</Empty> : <div className={card}><EmptyState icon={Database} title={t("noRecords")} body={t("noRecordsBody")} /></div>;
  const pages = Math.ceil(data.total / data.limit);
  return (
    <>
      <RecordTable d={data} />
      <nav aria-label={t("pages")} className="mt-4 flex items-center justify-between gap-3 text-sm text-ax-muted"><p>{t("total", { n: data.total })}</p>
        {pages > 1 && <div className="flex items-center gap-3"><button type="button" className={ghostBtn} disabled={data.page <= 1} onClick={() => onPage(data.page - 1)}>{t("prev")}</button><span className="tabular-nums">{t("pageOf", { n: data.page, total: pages })}</span><button type="button" className={ghostBtn} disabled={data.page >= pages} onClick={() => onPage(data.page + 1)}>{t("next")}</button></div>}</nav>
    </>
  );
}
function RecordTable({ d }: { d: RecordList }) {
  const t = useTranslations("flow.forms");
  const { text } = useValue(d.currency);
  const format = useFormatter();
  // O primeiro campo de texto já é o nome do registro.
  const first = d.fields.find((x) => x.type === "text")?.key;
  const cols: FormField[] = d.fields.filter((x) => CELL.includes(x.type) && x.key !== first).slice(0, 4);
  const right = (f: FormField) => (f.type === "money" || f.type === "number" ? "text-right tabular-nums" : "text-left");
  const cell = (f: FormField, r: RecordRow) => { const v = r.data[f.key]; return f.type === "record" && v ? (v as { name: string }).name : text(f.type, v); };
  return (
    <div className={`${card} overflow-x-auto`}><table className="w-full text-sm">
      <thead><tr className="border-b border-ax-border text-xs text-ax-muted"><th scope="col" className="px-5 py-3 text-left font-medium">{t("record")}</th>{cols.map((c, i) => <th key={c.key} scope="col" className={`px-3 py-3 font-medium ${right(c)} ${i > 1 ? "hidden lg:table-cell" : "hidden sm:table-cell"}`}>{c.label}</th>)}<th scope="col" className="px-5 py-3 text-right font-medium">{t("updatedAt")}</th></tr></thead>
      <tbody>{d.items.map((r) => <tr key={r.id} className="border-b border-ax-border last:border-0 hover:bg-ax-surface-2">
        <td className="max-w-80 px-5 py-3"><Link href={`/forms/records/${r.id}`} className="block truncate font-medium hover:text-ax-accent"><span className="mr-2 font-normal tabular-nums text-ax-muted">#{r.number}</span>{r.title}</Link></td>
        {cols.map((c, i) => <td key={c.key} className={`max-w-56 truncate px-3 py-3 ${right(c)} ${i > 1 ? "hidden lg:table-cell" : "hidden sm:table-cell"}`}>{cell(c, r)}</td>)}
        <td className="whitespace-nowrap px-5 py-3 text-right text-xs text-ax-muted">{format.dateTime(new Date(r.updatedAt), { dateStyle: "short" })}</td></tr>)}</tbody></table></div>
  );
}

// ---------- Preencher ----------
export function FillPage({ id }: { id: string }) {
  const t = useTranslations("flow.forms");
  const { data: f, error } = useResource<FormInfo>(`forms/${id}`);
  if (!f) return <Page title={t("title")}><Pending error={error} /></Page>;
  if (f.status !== "active" || !f.spec?.keepRecords) return <Page title={f.name}><Empty>{t("cannotFill")}</Empty></Page>;
  return <Fill f={f} />;
}
function Fill({ f }: { f: FormInfo }) {
  const t = useTranslations("flow.forms");
  const tp = useTranslations("flow.process");
  const me = useMe();
  const router = useRouter();
  const { toasts, push } = useToasts();
  const errorText = useActionError();
  const form = useForm(f.spec!.fields, {});
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true);
    try { const r = await formsApi.submit(f.id, form.value); router.push(r.pending ? `/flows/runs/${r.instanceId}` : `/forms/records/${r.recordId}`); }
    catch (err) { push("error", form.fail(err) ? tp("checkFields") : errorText(err)); setBusy(false); }
  }
  return (
    <Page title={f.name}>
      <Link href={`/forms/${f.id}`} className={back}><ArrowLeft aria-hidden className="size-4" />{t("backForm")}</Link>
      {f.description && <p className="mb-2 max-w-3xl text-sm text-ax-muted">{f.description}</p>}
      {f.spec!.approver && <p className="mb-5 text-sm text-ax-muted"><ApprovedBy f={f} /></p>}
      <form noValidate onSubmit={submit} className={`${card} max-w-3xl p-5 sm:p-6`}><FormFields fields={f.spec!.fields} value={form.value} set={form.set} errors={form.errors} currency={f.currency} />
        <div className="mt-6 flex items-center gap-3"><button type="submit" className={btn} disabled={busy || !!me.support}>{t(f.spec!.approver ? "sendApproval" : "saveRecord")}</button><Link href={`/forms/${f.id}`} className={ghostBtn}>{t("cancel")}</Link></div></form>
      <Toasts toasts={toasts} />
    </Page>
  );
}

// ---------- Registro ----------
export function RecordPage({ id }: { id: string }) {
  const t = useTranslations("flow.forms");
  const { data: r, error, reload } = useResource<RecordDetail>(`forms/records/${id}`);
  if (!r) return <Page title={t("record")}><Link href="/forms" className={back}><ArrowLeft aria-hidden className="size-4" />{t("back")}</Link><Pending error={error} /></Page>;
  return <RecordBody r={r} reload={reload} />;
}
function RecordBody({ r, reload }: { r: RecordDetail; reload: () => Promise<unknown> }) {
  const t = useTranslations("flow.forms");
  const me = useMe();
  const format = useFormatter();
  const errorText = useActionError();
  const { toasts, push } = useToasts();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const when = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "short", timeStyle: "short" });
  const fields = [...r.fields, ...r.oldFields];
  async function move(to: "archive" | "restore") {
    if (to === "archive" && !confirm(t("archiveRecordConfirm", { name: r.title }))) return;
    setBusy(true);
    try { await api.post(`forms/records/${r.id}/${to}`, {}); push("success", t(to === "archive" ? "recordArchived" : "recordRestored")); } catch (e) { push("error", errorText(e)); }
    await reload(); setBusy(false);
  }
  return (
    <Page title={<span className="flex flex-wrap items-center gap-3"><span className="font-normal tabular-nums text-ax-muted">#{r.number}</span>{r.title}{r.status === "archived" && <FormStatusPill s="archived" />}</span>} actions={!me.support && !editing && <>
      {r.can.archive && (r.status === "active" ? !r.change && <button type="button" className={`${ghostBtn} inline-flex items-center gap-2`} disabled={busy} onClick={() => move("archive")}><Archive aria-hidden className="size-4" />{t("archiveRecord")}</button>
        : <button type="button" className={`${ghostBtn} inline-flex items-center gap-2`} disabled={busy} onClick={() => move("restore")}><ArchiveRestore aria-hidden className="size-4" />{t("restore")}</button>)}
      {r.can.edit && <button type="button" className={`${btn} inline-flex items-center gap-2`} onClick={() => setEditing(true)}><Pencil aria-hidden className="size-4" />{t(r.approval ? "propose" : "edit")}</button>}</>}>
      <Link href={`/forms/${r.formId}`} className={back}><ArrowLeft aria-hidden className="size-4" />{r.formName}</Link>
      {r.change && <p className="mb-6 flex flex-wrap items-center gap-2 rounded-ax border border-ax-info/40 bg-ax-info/10 px-4 py-3 text-sm"><Clock3 aria-hidden className="size-4 text-ax-info" />{t("changeWaiting")} <Link className="text-ax-accent hover:underline" href={`/flows/runs/${r.change.id}`}>{t("seeRequest", { n: r.change.number })}</Link></p>}
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <section className={`${card} min-w-0 p-5 sm:p-6`}>{editing ? <EditRecord r={r} onClose={() => setEditing(false)} onSaved={async () => { await reload(); setEditing(false); push("success", t("recordSaved")); }} onError={(x) => push("error", x)} /> : <DataView fields={fields} data={r.data} currency={r.currency} wide />}</section>
        <section className={`${card} min-w-0 p-5 text-sm`}><h2 className="font-semibold">{t("history")}</h2>
          <ol className="mt-4 grid gap-5">{r.history.map((h) => <li key={h.id} className="min-w-0"><p className="font-medium">{t(`events.${h.event}`)}</p><p className="text-xs text-ax-muted">{[h.by, when(h.at)].filter(Boolean).join(" · ")}{h.instanceId && <> · <Link className="text-ax-accent hover:underline" href={`/flows/runs/${h.instanceId}`}>{h.caseNumber != null ? t("seeRequest", { n: h.caseNumber }) : t("seeCase")}</Link></>}</p>
            {Object.keys(h.changes).length > 0 && <div className="mt-2"><ChangesView fields={fields} changes={h.changes} currency={r.currency} /></div>}</li>)}</ol></section>
      </div>
      <Toasts toasts={toasts} />
    </Page>
  );
}

function EditRecord({ r, onClose, onSaved, onError }: { r: RecordDetail; onClose: () => void; onSaved: () => Promise<void>; onError: (text: string) => void }) {
  const t = useTranslations("flow.forms");
  const tp = useTranslations("flow.process");
  const router = useRouter();
  const errorText = useActionError();
  const form = useForm(r.fields, r.data);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true);
    try {
      const x = await formsApi.change(r.id, r.rev, form.value);
      if (x.pending) router.push(`/flows/runs/${x.instanceId}`); else await onSaved();
    } catch (err) { onError(form.fail(err) ? tp("checkFields") : errorText(err)); setBusy(false); }
  }
  return (
    <form noValidate onSubmit={submit}>
      {r.approval && <p className="mb-5 rounded-ax-sm border-l-2 border-ax-info bg-ax-bg px-3 py-2 text-sm text-ax-muted">{t("proposeHint")}</p>}
      <FormFields fields={r.fields} value={form.value} set={form.set} errors={form.errors} currency={r.currency} />
      <div className="mt-6 flex items-center gap-3"><button type="submit" className={btn} disabled={busy}>{t(r.approval ? "sendApproval" : "saveRecord")}</button><button type="button" className={ghostBtn} disabled={busy} onClick={onClose}>{t("cancel")}</button></div>
    </form>
  );
}
