"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { btn, ghostBtn, input } from "@/components/desk/ui";
import type { Team } from "@/lib/desk/api";
import { GROUPS, STAFF_ROLES, TIME_DIMS, type Dashboard, type Dim, type MetricInfo, type StaffRole, type Widget, type WidgetType } from "@/lib/insights";

const label = "grid gap-1 text-xs text-ax-muted";
const field = `${input} text-ax-text`;

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }}
      className="m-auto w-[min(92vw,480px)] rounded-ax-xl border border-ax-border bg-ax-surface p-5 text-ax-text shadow-ax-pop backdrop:bg-black/60">
      <h2 className="mb-4 text-lg font-semibold">{title}</h2>
      {children}
    </dialog>
  );
}

const typesFor = (m: MetricInfo): WidgetType[] => ["number", ...(m.dims.some((d) => TIME_DIMS.includes(d)) && m.unit !== "nps" ? ["line" as const] : []), "bar", "table"];
const dimsFor = (m: MetricInfo, type: WidgetType): Dim[] => (type === "number" ? [] : type === "line" ? m.dims.filter((d) => TIME_DIMS.includes(d)) : m.dims);

/** Escolhe indicador, formato e agrupamento; nunca deixa montar combinação que a API recusaria. */
export function WidgetForm({ initial, metrics, onSave, onClose }: { initial: Widget | null; metrics: MetricInfo[]; onSave: (w: Widget) => void; onClose: () => void }) {
  const t = useTranslations("insights");
  const [w, setW] = useState<Widget>(() => initial ?? { id: crypto.randomUUID().slice(0, 8), type: "number", metric: metrics[0]!.key, groupBy: null, width: 1 });
  const metric = metrics.find((m) => m.key === w.metric) ?? metrics[0]!;
  const fit = (next: Widget): Widget => {
    const m = metrics.find((x) => x.key === next.metric)!;
    const type = typesFor(m).includes(next.type) ? next.type : "number";
    const dims = dimsFor(m, type);
    return { ...next, type, groupBy: dims.length ? (next.groupBy && dims.includes(next.groupBy) ? next.groupBy : dims[0]!) : null };
  };
  return (
    <Modal title={t(initial ? "editWidget" : "addWidget")} onClose={onClose}>
      <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); onSave({ ...w, title: w.title?.trim() || undefined }); }}>
        <label className={label}>{t("metric")}<select className={field} value={w.metric} onChange={(e) => setW(fit({ ...w, metric: e.target.value }))}>
          {GROUPS.map((g) => {
            const list = metrics.filter((m) => m.group === g);
            return list.length ? <optgroup key={g} label={t(`groups.${g}` as never)}>{list.map((m) => <option key={m.key} value={m.key}>{t(`metrics.${m.key}` as never)}</option>)}</optgroup> : null;
          })}
        </select></label>
        <p className="-mt-1 text-xs text-ax-subtle">{t(`help.${metric.key}` as never)}</p>
        <div className="grid grid-cols-2 gap-3">
          <label className={label}>{t("format")}<select className={field} value={w.type}
            onChange={(e) => { const type = e.target.value as WidgetType; setW(fit({ ...w, type, width: type === "number" ? w.width : Math.max(2, w.width) })); }}>
            {typesFor(metric).map((x) => <option key={x} value={x}>{t(`formats.${x}` as never)}</option>)}</select></label>
          <label className={label}>{t("groupBy")}<select className={field} disabled={w.type === "number"} value={w.groupBy ?? ""} onChange={(e) => setW({ ...w, groupBy: e.target.value as Dim })}>
            {w.type === "number" && <option value="">—</option>}
            {dimsFor(metric, w.type).map((d) => <option key={d} value={d}>{t(`dims.${d}` as never)}</option>)}</select></label>
          <label className={label}>{t("width")}<select className={field} value={w.width} onChange={(e) => setW({ ...w, width: Number(e.target.value) })}>
            {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{t("columns", { n })}</option>)}</select></label>
          <label className={label}>{t("widgetTitle")}<input className={field} maxLength={60} value={w.title ?? ""} placeholder={t(`metrics.${w.metric}` as never)} onChange={(e) => setW({ ...w, title: e.target.value })} /></label>
        </div>
        <div className="mt-2 flex justify-end gap-2"><button type="button" className={ghostBtn} onClick={onClose}>{t("cancel")}</button><button className={btn}>{t("apply")}</button></div>
      </form>
    </Modal>
  );
}

export interface Sharing { visibility: Dashboard["visibility"]; teamIds: string[]; roles: StaffRole[]; defaultFor: StaffRole[] }

/** Quem vê o painel e para quem ele abre primeiro. Técnico só compartilha com as próprias equipes. */
export function ShareDialog({ dashboard, teams, role, onSave, onClose }:
  { dashboard: Dashboard; teams: Team[]; role: string; onSave: (s: Sharing) => void; onClose: () => void }) {
  const t = useTranslations("insights");
  const tr = useTranslations("app.roles");
  const [s, setS] = useState<Sharing>({ visibility: dashboard.visibility, teamIds: dashboard.teamIds, roles: dashboard.roles, defaultFor: dashboard.defaultFor });
  const manager = role === "admin" || role === "manager";
  const toggle = <V,>(list: V[], v: V) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const check = (checked: boolean, onChange: () => void, text: string, key: string) => (
    <label key={key} className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-[var(--ax-accent)]" checked={checked} onChange={onChange} />{text}</label>
  );
  const options: Sharing["visibility"][] = role === "technician" ? ["private", "shared"] : ["private", "shared", "org"];
  return (
    <Modal title={t("share")} onClose={onClose}>
      <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); onSave(s); }}>
        <fieldset className="grid gap-2"><legend className="mb-1 text-xs text-ax-muted">{t("whoSees")}</legend>
          {options.map((v) => (
            <label key={v} className="flex items-center gap-2 text-sm"><input type="radio" name="visibility" className="accent-[var(--ax-accent)]" checked={s.visibility === v} onChange={() => setS({ ...s, visibility: v })} />{t(`visibility.${v}` as never)}</label>
          ))}
        </fieldset>
        {s.visibility === "shared" && (
          <div className="grid grid-cols-2 gap-4">
            <fieldset className="grid max-h-40 content-start gap-1.5 overflow-auto"><legend className="mb-1 text-xs text-ax-muted">{t("teams")}</legend>
              {teams.length ? teams.map((x) => check(s.teamIds.includes(x.id), () => setS({ ...s, teamIds: toggle(s.teamIds, x.id) }), x.name, x.id)) : <span className="text-xs text-ax-subtle">{t("noTeams")}</span>}
            </fieldset>
            {role !== "technician" && (
              <fieldset className="grid content-start gap-1.5"><legend className="mb-1 text-xs text-ax-muted">{t("roles")}</legend>
                {STAFF_ROLES.map((r) => check(s.roles.includes(r), () => setS({ ...s, roles: toggle(s.roles, r) }), tr(r), r))}
              </fieldset>
            )}
          </div>
        )}
        {manager && (
          <fieldset className="grid grid-cols-2 gap-1.5"><legend className="mb-1 text-xs text-ax-muted">{t("defaultFor")}</legend>
            {STAFF_ROLES.map((r) => check(s.defaultFor.includes(r), () => setS({ ...s, defaultFor: toggle(s.defaultFor, r) }), tr(r), r))}
          </fieldset>
        )}
        <div className="flex justify-end gap-2"><button type="button" className={ghostBtn} onClick={onClose}>{t("cancel")}</button><button className={btn}>{t("apply")}</button></div>
      </form>
    </Modal>
  );
}
