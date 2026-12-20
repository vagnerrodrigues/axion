"use client";

import { ListChecks, Lock, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { Avatar, Card, EmptyState, PanelHeader, Tooltip } from "@/components/ui/primitives";
import { api, type TimeEntry } from "@/lib/desk/api";
import { formatDuration, formatTotal, parseDuration } from "@/lib/desk/duration";
import { fieldCls, iconBtn, Menu, primaryBtn, secondaryBtn, Segmented, Spinner } from "./parts";

export function totals(entries: TimeEntry[], meId?: string) {
  const total = entries.reduce((s, e) => s + e.minutes, 0);
  const billable = entries.reduce((s, e) => s + (e.billable ? e.minutes : 0), 0);
  const mine = meId ? entries.reduce((s, e) => s + (e.identityId === meId ? e.minutes : 0), 0) : 0;
  return { total, billable, nonBillable: total - billable, mine };
}

/**
 * Apontamentos já registrados no chamado, com resumo. Edita/exclui quem apontou ou gestor
 * (mesma regra da API); período de contrato fechado fica travado.
 */
export function TimeEntries({ ticketId, entries, meId, canManage, readOnly, onChanged, notify }: {
  ticketId: string; entries: TimeEntry[]; meId: string; canManage: boolean; readOnly?: boolean;
  onChanged: () => Promise<void>; notify: (tone: "success" | "error", text: string) => void;
}) {
  const t = useTranslations("desk.workspace.entries");
  const format = useFormatter();
  const [editing, setEditing] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const sum = totals(entries);
  const list = [...entries].sort((a, b) => (b.workDate + (b.createdAt ?? "")).localeCompare(a.workDate + (a.createdAt ?? "")));

  const errorText = (e: unknown) => {
    const code = (e as { code?: string }).code;
    return t(code === "period_closed" ? "periodClosed" : code === "forbidden_role" ? "forbidden" : "error");
  };

  async function remove(id: string) {
    setBusy(id);
    try { await api.del(`tickets/${ticketId}/time-entries/${id}`); notify("success", t("deleted")); setConfirm(null); await onChanged(); }
    catch (e) { notify("error", errorText(e)); }
    finally { setBusy(null); }
  }

  return (
    <Card className="p-5" aria-label={t("title")}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-[12rem] flex-1"><PanelHeader icon={ListChecks} title={t("title")} /></div>
        <dl className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ax-muted">
          <div className="flex gap-1.5"><dt>{t("total")}</dt><dd className="font-semibold tabular-nums text-ax-text">{formatTotal(sum.total)}</dd></div>
          <div className="flex gap-1.5"><dt>{t("billable")}</dt><dd className="font-semibold tabular-nums text-ax-text">{formatTotal(sum.billable)}</dd></div>
          <div className="flex gap-1.5"><dt>{t("nonBillable")}</dt><dd className="font-semibold tabular-nums text-ax-text">{formatTotal(sum.nonBillable)}</dd></div>
        </dl>
      </div>

      {list.length === 0 ? <EmptyState compact icon={ListChecks} title={t("empty")} body={t("emptyBody")} /> : (
        <ul className="mt-3 divide-y divide-ax-border">
          {list.map((e) => {
            const editable = !readOnly && !e.locked && !e.invoicedAt && (e.identityId === meId || canManage);
            if (editing === e.id) return (
              <EditRow key={e.id} entry={e} onCancel={() => setEditing(null)}
                onSave={async (patch) => {
                  try { await api.patch(`tickets/${ticketId}/time-entries/${e.id}`, patch); notify("success", t("updated")); setEditing(null); await onChanged(); }
                  catch (err) { notify("error", errorText(err)); }
                }} />
            );
            return (
              <li key={e.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 py-3 md:grid-cols-[minmax(150px,190px)_92px_minmax(0,1fr)_auto]">
                <div className="flex min-w-0 items-center gap-2.5">
                  <Avatar name={e.authorName ?? "?"} size={28} />
                  <span className="truncate text-sm font-medium">{e.identityId === meId ? t("you") : e.authorName ?? "—"}</span>
                </div>
                <time dateTime={e.workDate} className="hidden text-xs tabular-nums text-ax-muted md:block">
                  {format.dateTime(new Date(`${e.workDate}T12:00:00`), { dateStyle: "short" })}
                </time>
                <p className="col-span-2 min-w-0 text-sm text-ax-text/90 md:col-span-1 md:truncate" title={e.description ?? undefined}>
                  <span className="mr-2 text-xs tabular-nums text-ax-muted md:hidden">{format.dateTime(new Date(`${e.workDate}T12:00:00`), { dateStyle: "short" })}</span>
                  {e.description || <span className="text-ax-subtle">{t("noDescription")}</span>}
                </p>
                <div className="col-start-2 row-start-1 flex items-center justify-end gap-2.5 md:col-start-auto md:row-start-auto">
                  <span className="text-sm font-semibold tabular-nums">{formatDuration(e.minutes)}</span>
                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${e.billable ? "bg-ax-success/12 text-ax-success" : "bg-ax-surface-3 text-ax-muted"}`}>
                    {t(e.billable ? "billableTag" : "nonBillableTag")}
                  </span>
                  {confirm === e.id ? (
                    <span className="flex items-center gap-1.5">
                      <button type="button" className="rounded-ax-sm bg-ax-danger/15 px-2 py-1 text-xs font-medium text-ax-danger hover:bg-ax-danger/25" disabled={busy === e.id} onClick={() => remove(e.id)}>
                        {busy === e.id ? <Spinner className="size-3.5" /> : t("confirmDelete")}
                      </button>
                      <button type="button" className="rounded-ax-sm px-2 py-1 text-xs text-ax-muted hover:text-ax-text" onClick={() => setConfirm(null)}>{t("cancel")}</button>
                    </span>
                  ) : editable ? (
                    <Menu label={t("actions")} buttonClass={iconBtn} width="w-44" trigger={<MoreHorizontal aria-hidden className="size-4" />}
                      items={[
                        { key: "edit", label: t("edit"), icon: Pencil, onSelect: () => setEditing(e.id) },
                        { key: "del", label: t("delete"), icon: Trash2, danger: true, onSelect: () => setConfirm(e.id) },
                      ]} />
                  ) : (e.locked || e.invoicedAt) ? (
                    <Tooltip content={t("lockedHint")}><span className="grid size-8 place-items-center text-ax-subtle" aria-label={t("lockedHint")}><Lock aria-hidden className="size-3.5" /></span></Tooltip>
                  ) : <span className="size-8" aria-hidden />}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

function EditRow({ entry, onSave, onCancel }: {
  entry: TimeEntry; onCancel: () => void;
  onSave: (patch: { minutes: number; description: string; billable: boolean }) => Promise<void>;
}) {
  const t = useTranslations("desk.workspace.entries");
  const [desc, setDesc] = useState(entry.description ?? "");
  const [time, setTime] = useState(formatDuration(entry.minutes));
  const [billable, setBillable] = useState(entry.billable ? "yes" : "no");
  const [busy, setBusy] = useState(false);
  const minutes = parseDuration(time);
  const invalid = !desc.trim() || minutes === null;
  return (
    <li className="py-3">
      <form className="grid gap-2 rounded-ax-lg border border-ax-accent/30 bg-ax-bg p-3 md:grid-cols-[minmax(0,1fr)_120px_auto_auto]"
        onSubmit={async (ev) => { ev.preventDefault(); if (invalid) return; setBusy(true); await onSave({ minutes: minutes!, description: desc.trim(), billable: billable === "yes" }); setBusy(false); }}>
        <input value={desc} onChange={(e) => setDesc(e.target.value)} aria-label={t("description")} className={fieldCls} autoFocus maxLength={2000} />
        <input value={time} onChange={(e) => setTime(e.target.value)} aria-label={t("time")} aria-invalid={minutes === null}
          className={`${fieldCls} tabular-nums ${minutes === null ? "border-ax-danger/60" : ""}`} />
        <Segmented size="sm" label={t("billing")} value={billable} onChange={setBillable}
          options={[{ value: "yes", label: t("billableTag") }, { value: "no", label: t("nonBillableTag"), tone: "neutral" }]} />
        <div className="flex gap-2">
          <button type="button" className={secondaryBtn} onClick={onCancel}>{t("cancel")}</button>
          <button type="submit" className={primaryBtn} disabled={invalid || busy}>{busy ? <Spinner /> : t("save")}</button>
        </div>
      </form>
    </li>
  );
}
